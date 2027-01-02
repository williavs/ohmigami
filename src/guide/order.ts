// Assembly plan for one sculpture: the order of soldering and mounting steps, plain titles
// ("Solder the ground rail", "Wire the red LED"), one short note per step that matters for this step,
// and one line per piece or part. Flat panels are soldered on paper first, then stood up square on a block.
import { frameColours, type WireColour } from '../wire-colour.ts';
import { selfPoweredBoardName } from '../checks/complete.ts';
import { fastFusePhrase } from '../checks/fuse.ts';
import { segmentClosest3 } from '../engine/obb.ts';
import { rotPt } from '../engine/math.ts';
import type { KineticBearingGuide, KineticPiece, MotionArrow } from '../kinetic/index.ts';
import type { Built, Parts, Spec, V3 } from '../types.ts';
import type { DirectJoin, LegConnection } from './build-rules.ts';
import type { Design } from './design.ts';
import { partitionUnitIntoPanels, type FlatPanel, type PanelWireInput, type PieceTouch, type UnitPartition } from './panels.ts';
import { TITLE_VERBS, frameOf, leadsWithLaterPiece, mixedJoin, pieceEndName, reversedLine, shortName, titleOk } from './plain.ts';
import { pinPoint, SUPPORT, tableHeight, type Joint, type Piece } from './pieces.ts';
import { distanceBetween } from './vector.ts';
import {
  isResistorPart,
  isTabbed18650Part,
  plainGuideWording,
  plainNetName,
  plainPartName,
  plainPinName,
  plainPinPhrase,
  shortNetName,
} from './words.ts';

export type StepKind =
  | 'prepare'
  | 'frame'
  | 'panel'
  | 'raise'
  | 'parts'
  | 'solder'
  | 'bearing'
  | 'wheel'
  | 'motor'
  | 'bands'
  | 'check'
  | 'power';

export type NumberedKineticPiece = KineticPiece & {
  /** Global sequential piece number (continues right after circuit pieces). */
  number: number;
  colour: WireColour;
};

export type HoldingAid = 'tape' | 'block' | 'third-hand' | 'spacers' | 'none';

export type Step = {
  kind: StepKind;
  unitId: string;
  unitName: string;
  /** Verb title, six words at most ("Solder the ground rail"). */
  title: string;
  /** At most two short sentences true for this step only; often empty. */
  note: string;
  /** One line per piece added in this step: "#4  73 mm  battery minus tab to #1". */
  pieceLines: string[];
  /** For steps of loose kinetic wires: the plain name of each piece by its number, so titles and notes say what they are. */
  pieceTitles?: Record<number, string>;
  /** One line per part placed or soldered in this step; empty when the step needs none. */
  partLines: string[];
  /** Primary holding aid drawn in the step picture. */
  holdingAid: HoldingAid;
  /** Circuit brass/sleeved piece numbers added in this step (piece number === order of use). */
  pieces: number[];
  /** Kinetic piece numbers added in this step. */
  kineticPieces: number[];
  /** Part IDs placed in this step. */
  newParts: string[];
  /** Bendable part legs soldered in this step. */
  newLegs: LegConnection[];
  /** Sub-8 mm solder-drop / bent-leg direct joins made in this step. */
  newDirectJoins: DirectJoin[];
  /** 3D solder joints made in this step (each joint appears in exactly one step). */
  joints: V3[];
  /** Everything already on the sculpture before this step (drawn in quiet grey). */
  priorPieces: number[];
  priorKineticPieces: number[];
  priorParts: string[];
  priorLegs: LegConnection[];
  /** If true, draw the square metal block holding panels/uprights square in the step picture. */
  showSquareBlock?: boolean;
  /** Representative flat panel when this step solders flat panel(s) on paper. */
  panel?: FlatPanel;
  /** How many identical/mirrored copies of `panel` are made in this step. */
  panelCount?: number;
  /** Already-soldered kinetic pieces highlighted as newly joined in a panel-join step. */
  highlightKineticPieces?: number[];
  /** Already-placed parts the step names again (the speed board whose labels are checked): drawn new in the picture. */
  highlightParts?: string[];
  /** Earlier kinetic pieces already joined into the assembly before this step (excludes unjoined panels). */
  assembledKineticPieces?: number[];
  /** Motion arrows to draw in this step's picture. */
  arrows?: MotionArrow[];
  /** The job a kinetic step does ("A-frame towers"): steps with the same job are merged, never renamed. */
  kineticSubject?: string;
  /** Frame wires this step joins (the ones the light stick and its resistor are soldered to, plus the seat's own wires). */
  carriedKinetic?: number[];
  /** For the step that fits the light sticks: one seat / blade shown close up, and where each end is soldered. */
  mountedSample?: MountedSample;
};

/** One end of a mounted light stick or resistor: the wire piece it is soldered to, and whether it is the plus end. */
export type MountedSampleEnd = { at: V3; piece?: number; plus: boolean };
export type MountedSampleItem = {
  id: string; type: string; label: string; name: string; pos: V3; rot: V3; ends: MountedSampleEnd[];
};
export type MountedSample = {
  /** The wire pieces of the one seat / blade the picture draws close up. */
  pieces: number[];
  items: MountedSampleItem[];
  /** "8 the same": how many alike bodies carry the same stick and resistor pair. */
  same: number;
};

export type GuideUnit = {
  id: string;
  name: string;
  /** Short freed-wire names of the pieces laid out on the mat before the unit's steps. */
  matLabels: string[];
  circuitPieces: number[];
  kineticPieces: number[];
  partition: UnitPartition;
  steps: Step[];
};

export type Assembly = {
  pieces: Piece[];
  kineticPieces: NumberedKineticPiece[];
  legConnections: LegConnection[];
  directJoins: DirectJoin[];
  units: GuideUnit[];
  steps: Step[];
  flatJointCount: number;
  totalJointCount: number;
};

const CELL_TYPES = new Set(['cell18650']);
const HEAT_SENSITIVE_TYPES = new Set([
  'ne555', 'led', 'npn', 'pico', 'esp32c3supermini', 'st7789', 'tft28',
  'inmp441', 'charger', 'ky040', 'af-4090-usbc-breakout', 'af-6049-i2s-mic',
  'af-711-dc-toy-motor', 'n20-gearmotor', 'pwm-speed-board-1803bk', 'af-1143-micro-servo',
]);
const TRANSISTOR_TYPES = new Set(['npn']);
const LEVEL_WITHIN_MM = 0.08;

const typeOf = (spec: Spec, id: string) => spec.parts.find(part => part.id === id)?.type ?? '';
export const isCell = (spec: Spec, id: string) => CELL_TYPES.has(typeOf(spec, id));
const isMotorPart = (spec: Spec, id: string) => {
  const t = typeOf(spec, id);
  return t === 'n20-gearmotor' || t === 'af-711-dc-toy-motor' || t === 'af-1143-micro-servo';
};
const isHeatSensitivePart = (spec: Spec, id: string): boolean => {
  const t = typeOf(spec, id);
  return (
    HEAT_SENSITIVE_TYPES.has(t) ||
    isTabbed18650Part({ type: t }) ||
    t.startsWith('kc-led-') ||
    t.startsWith('kc-dip-') ||
    t.startsWith('kc-to-92') ||
    t.startsWith('kc-to-220') ||
    t.startsWith('kc-pico') ||
    t.startsWith('af-')
  );
};
const isTransistor = (spec: Spec, id: string) => {
  const t = typeOf(spec, id);
  return TRANSISTOR_TYPES.has(t) || t.startsWith('kc-to-92');
};

const heights = (piece: Piece) => piece.corners.map(corner => corner[2]);
const isLevel = (piece: Piece) => Math.max(...heights(piece)) - Math.min(...heights(piece)) < LEVEL_WITHIN_MM;
const hasPin = (piece: Piece) => piece.joints.some(joint => joint.pins.length > 0);
const hasFoot = (piece: Piece) => piece.joints.some(joint => joint.foot);
export const restsOnSheet = (piece: Piece) => hasFoot(piece) || isLevel(piece);

const MAX_NEW_PIECES_PER_STEP = 6;
const listWords = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
const mm = (value: number) => `${value.toFixed(1)} mm`;
const shortMm = (value: number) => `${Math.round(value)} mm`;
const stripTrailingMm = (name: string) => name.replace(/\s*\((\d+(?:\.\d+)?)\s*mm\)\s*$/i, '').trim();
const lowerKeepingAcronyms = (name: string) =>
  plainGuideWording(name.toLowerCase())
    .replace(/\bd-shaft\b/g, 'D-shaft')
    .replace(/\bl-bent\s+/g, '')
    .replace(/\bid(?=\s+\d)/g, 'ID');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sentence = (text: string) => (text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : '');
const firstWord = (text: string) => text.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
const isPiecePart = (type: string) => type === 'led' || type.startsWith('kc-led-') || type.startsWith('led-filament-');

const DANGLING_WORDS = /^(and|the|of|to|in|inner|with|on|for|a|an|or|by|from|at|outer)$/i;
/** A title that would run past six words is shortened to its head noun name ("l-bent deck spokes", "inner centering
 *  guide ring"), never cut off mid-name: the "and ..." tail goes first, then leading modifiers. */
function fitTitleWords(words: string[]): string[] {
  if (words.length <= 6) return words;
  const theIdx = words.indexOf('the');
  const head = theIdx >= 0 ? words.slice(0, theIdx + 1) : words.slice(0, 1);
  let rest = theIdx >= 0 ? words.slice(theIdx + 1) : words.slice(1);
  while (rest.length > 1 && DANGLING_WORDS.test(rest.at(-1)!)) rest = rest.slice(0, -1);
  const lastWord = rest.at(-1) ?? '';
  const wasPlural = /[a-z]s$/i.test(lastWord) && !/ss$|pieces$|wires$/i.test(lastWord);
  const andIdx = rest.findIndex(w => /^and$/i.test(w));
  if (andIdx > 0) {
    rest = rest.slice(0, andIdx);
    if (wasPlural) rest[rest.length - 1] = pluralPhrase(rest[rest.length - 1], 2).split(' ').at(-1)!;
  }
  while (head.length + rest.length > 6 && rest.length > 1) rest = rest.slice(1);
  const out = [...head, ...rest].slice(0, 6);
  while (out.length > 2 && DANGLING_WORDS.test(out.at(-1)!)) out.pop();
  return out;
}
/** Clamps a title to the plain form: verb first, six words at most, no numbers, a full name (never cut). */
function plainTitle(title: string): string {
  const words = plainGuideWording(title).replace(/[—–]/g, ' ').split(/\s+/).filter(word => word && !/^[()]$/.test(word));
  const clean = words.filter(word => !/#\d|[()]/.test(word));
  const src = clean.length >= 2 ? clean : words;
  // A trailing count ("Place the resistors and small parts 2") is not part of the name; a plate number is.
  const out = fitTitleWords(src).join(' ').replace(/(?<!plate) (?:(?:\d+)|one|two|three|four|five|six|seven|eight|nine|ten)$/i, '');
  return upperTitle(out);
}
/** Capitalises the first word and keeps part capitals ("CD4017", "N20", "USB-C", "LEDs") wherever the wording changed case. */
function upperTitle(text: string): string {
  return keepPartCapitals(text)
    .replace(/^[a-z]/, c => c.toUpperCase())
    .replace(/\b(a-frame|i2c|i2s|oled|tft)\b/gi, (_, w: string) => ({ 'a-frame': 'A-frame', 'i2c': 'I2C', 'i2s': 'I2S', oled: 'OLED', tft: 'TFT' })[w.toLowerCase()]!);
}
function isVerbTitle(title: string): boolean {
  const w = firstWord(title).replace(/[^a-z]/g, '');
  return (TITLE_VERBS as readonly string[]).includes(w) && titleOk(title);
}
/** A head only where the work really changes: Circuit, Body, Wings, Motor. */
function sectionHead(unitId: string, used: Set<string>): string {
  const head = /frame|body|airframe|cradle|tower|mast|pavilion/.test(unitId) ? 'Body'
    : /rotor/.test(unitId) ? 'Rotor'
      : /wing/.test(unitId) ? 'Wings'
        : /motor|drive/.test(unitId) ? 'Motor' : '';
  if (!head || used.has(head)) return '';
  used.add(head);
  return head;
}
/** A distinct plain title for the same job in other words: "Fit the X", "Install the X", "Seat the X". */
function synonymTitles(verbs: string[], phrase: string): string[] {
  return verbs.map(verb => `${verb} the ${phrase}`);
}
/** Keeps a step title distinct: the plain title, else the first alternative that is a plain verb title not used yet. */
function uniqueTitle(title: string, used: Set<string>, ...alts: string[]): string {
  for (const text of [title, ...alts]) {
    const clean = plainTitle(text);
    if (isVerbTitle(clean) && !used.has(clean.toLowerCase())) {
      used.add(clean.toLowerCase());
      return clean;
    }
  }
  const base = plainTitle(title);
  used.add(base.toLowerCase());
  return base;
}

/** Names generic helicopter kinetic wires from their 3D coordinates so every step states what it really adds. */
function descriptiveKineticName(kp: KineticPiece, built: Built, tableZ: number, allKinetic: readonly KineticPiece[]): string {
  const base = stripTrailingMm(plainGuideWording(kp.name));
  if (!/^(Bent wire|Curved wire|Curved wire loop|Straight wire|Brass ring\b)/i.test(base)) return plainGuideWording(kp.name);

  const xs = kp.corners.map(c => c[0]);
  const ys = kp.corners.map(c => c[1]);
  const zs = kp.corners.map(c => c[2]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  const spanX = maxX - minX, spanY = maxY - minY, spanZ = maxZ - minZ;

  if (kp.sourceId === 'helicopter-airframe') {
    const motor = built.parts.find(p => p.type === 'n20-gearmotor');
    const mX = motor ? (motor.box[0] + motor.box[1]) * 0.5 : -18;
    const mY = motor ? (motor.box[2] + motor.box[3]) * 0.5 : 0;
    const mZ0 = motor ? motor.box[4] : 14;
    const mZ1 = motor ? motor.box[5] : 50;
    const airPieces = allKinetic.filter(p => p.sourceId === 'helicopter-airframe');
    const tailMaxX = Math.max(...airPieces.flatMap(p => p.corners.map(c => c[0])));
    const boomStartX = mX + Math.max(42, (tailMaxX - mX) * 0.36);

    if (Math.abs(midX - mX) <= 12 && Math.abs(midY - mY) <= 12 && spanX < 25 && spanY < 20 && spanZ < 35) {
      if (minZ <= tableZ + 2.5) return 'N20 motor stand leg';
      if (maxZ > mZ1 + 1) return 'mast pylon strut';
      if (spanZ < 2.0) return 'N20 motor wrap collar';
      return 'N20 motor wrap post';
    }
    if (minZ <= tableZ + 2.5 && maxZ <= mZ0 + 18) {
      if (spanX > 35) return 'landing skid runner';
      if (spanY > 25 && spanZ < 2.5) return 'landing skid cross-brace';
      if (minX < mX - 28) return 'landing light bracket';
      return 'landing skid strut';
    }
    if (minX >= boomStartX - 2) {
      if (kp.kind === 'ring') return maxX > tailMaxX - 22 ? 'tail rotor hub ring' : 'tail-boom transition ring';
      if (minX > tailMaxX - 28) {
        if (kp.kind === 'curved') return 'tail rotor blade';
        if (spanY > 8 && spanZ < 4) return 'horizontal tailplane';
        if (maxZ > mZ0 + 28) return 'vertical tail fin';
        return 'tail boom rear frame';
      }
      if (spanX < 2.5) return 'tail boom bulkhead frame';
      if (spanY > 6.5 || spanZ > 7.5) return 'tail boom zigzag brace';
      return 'tail boom longeron';
    }
    if (maxZ > mZ1 + 1) return 'mast pylon strut';
    if (kp.kind === 'ring') return 'tail-boom transition ring';
    if (kp.kind === 'curved' && spanX < 2.5) return kp.cutLengthMm < 30 ? 'nose tip hoop' : 'cabin oval rib';
    if (kp.kind === 'curved') return 'cabin fuselage stringer';
    if (kp.kind === 'straight' && maxY > 5) return 'N20 motor wrap cabin tie';
    return 'cockpit frame strut';
  }

  if (kp.sourceId === 'helicopter-plus-wiper') {
    return kp.cutLengthMm > 50 ? 'plus wiper' : 'wiper base';
  }
  if (kp.sourceId === 'helicopter-main-rotor' || kp.unitId === 'heli-rotor') {
    if (kp.kind === 'curved') return 'rotor blade outline';
    if (kp.kind === 'ring' && kp.cutLengthMm > 25) return 'plus slip ring';
    if (kp.kind === 'ring') return 'rotor hub ring';
    if (kp.kind === 'straight' && spanZ > 15) return 'main rotor mast';
    if (kp.kind === 'straight') return 'rotor blade spar';
    return 'blade light-stick lead';
  }
  return plainGuideWording(kp.name);
}

/** The things a chunk of kinetic pieces is, in plain words ("tail boom longerons", "landing skid struts"), or the unit's own name. */
function chunkSummary(chunkNums: number[], kpByNum: Map<number, NumberedKineticPiece>, unitName: string): { title: string; all: string[] } {
  const counts = new Map<string, { count: number; raw: string; fallback: boolean }>();
  const fallback = fallbackName(unitName);
  for (const num of chunkNums) {
    // A brass ring or an unnamed wire in a step of named parts goes under the unit's own name (put last below).
    const own = plainKineticTitle(plainShapeName(kpByNum.get(num)?.name ?? ''));
    const name = own || fallback;
    if (!name) continue;
    const prev = counts.get(name);
    if (prev) prev.count++;
    else counts.set(name, { count: 1, raw: name, fallback: !own });
  }
  // A unit's parts named as one thing: "the walking beam and horsehead", not "the walking beam, horsehead".
  const unitHead = (s: string) => s.split(',').join(' and ').replace(/^(the\s+)?samson\s+/, '').replace(/\bbody\b/g, 'bodies');
  // Named parts of one unit are joined as a complement: "the walking beam and horsehead", not "the walking beam, horsehead".
  const named = /,/.test(unitName) ? unitName.replace(/\s*—.*$/, '').replace(/\bbody\b/g, 'bodies').split(',').join(' and ').replace(/ and pump rod$| and N20 motor wrap$/, '') : '';
  const unitParts = named.split(' and ');
  const tidy = (label: string) => {
    const head = unitHead(label);
    const packed = (x: string) => x.replace(/\s+/g, ' ').trim();
    const mine = packed(head);
    const body = packed(label);
    // "walking beam" alone is also the start of the unit's own name ("walking beam and pump rod"): join the next part.
    // A head that is whole parts ("horsehead", "samson post") joins what the unit name has next; a shortened head
    // ("walking beam", "post") takes the rest of its own part ("walking beam" -> "horsehead", "post" -> "crank bearings").
    const whole = unitParts.map(packed).includes(mine);
    const other = unitParts.map(packed).find(part => part !== mine && (whole ? part.startsWith(mine + ' ') : mine.startsWith(part + ' ')));
    const rest = other ? (whole ? other.slice(mine.length + 1) : mine.slice(other.length + 1)) : '';
    const missing = other && rest && !/ and /.test(body) ? `${body} and ${rest}` : body;
    return { text: missing, joined: missing !== body };
  };
  // The unit's own name (unnamed pieces) goes last: "the walking beam and horsehead", not "the walking beam and pump rod".
  const ordered = [...counts.values()].sort((a, b) => Number(a.fallback) - Number(b.fallback) || b.count - a.count);
  const labels = ordered.map(({ count, raw }) => (count > 1 ? { text: pluralPhrase(raw, count), joined: false } : tidy(raw)));
  if (labels.length === 0) return { title: lowerKeepingAcronyms(fallback || unitName), all: [] };
  const parts = labels.map(l => l.text);
  // Several kinds in one step: a step of one tight prose budget ("Bend two wires (139 mm), ...") names only the
  // first when the rest are unnamed wires, rings or bearings.
  const title = (list: string[], limit: number) => {
    if (list.length === 1) return list[0];
    // A named piece the unit is known for ("samson post walking-beam bearings") names the step over bare wire.
    const best = [...list].findIndex(t => /bearing|hub|collar|ring/.test(t));
    const lead = best >= 0 ? list[best] : list[0];
    const joined = list.length === 2 && !list.some(t => / and /.test(t)) ? `${list[0]} and ${list[1]}` : lead;
    // Four words at most: with its verb ("Add the ...") a title stays at six.
    return joined.length > limit || joined.split(' ').length > 4 ? lead : joined;
  };
  return { title: title(parts, 40), all: parts };
}
/** The unit's own short name ("hanging lighted seats"), or empty when it is too long to read as a piece. */
function fallbackName(unitName: string): string {
  const topic = unitTopic(unitName);
  return topic.split(' ').length <= 4 ? topic : '';
}
/** "tail boom longeron" ×3 → "tail boom longerons"; keeps capitals like N20 and LED. */
function pluralPhrase(phrase: string, count: number): string {
  // The plural goes on the noun, never after a bracket: "left brass eyelet slip bearings (fused plus)".
  const open = phrase.lastIndexOf(' (');
  const tail = open > 0 && phrase.trimEnd().endsWith(')') ? phrase.slice(open) : '';
  const words = (tail ? phrase.slice(0, open) : phrase).split(' ');
  const last = words.pop()!;
  const plural = last.endsWith('s') ? last : last.endsWith('y') && !/[aeiou]y$/.test(last) ? `${last.slice(0, -1)}ies` : /(ch|sh|x|z)$/.test(last) ? `${last}es` : `${last}s`;
  return [...words, plural].join(' ') + tail;
}

/**
 * Loose kinetic pieces of one unit, in steps of up to six wires that are the same job:
 * alike pieces share a bend step ("Bend the hanging lighted seat wires"), other small wires
 * are packed together by their job ("Fit the hanging lighted seats").
 */
function singleBatches(singles: NumberedKineticPiece[], withMotor: boolean): NumberedKineticPiece[][][] {
  // Alike pieces are one step, however many ("#46-51  83 mm each, 6 horses"): never split at six.
  const byJob = new Map<string, NumberedKineticPiece[]>();
  for (const kp of singles) {
    const name = plainKineticTitle(kp.name);
    const job = name ? `${name}|${Math.round(kp.cutLengthMm)}` : kp.shapeKey;
    const run = byJob.get(job) ?? [];
    run.push(kp);
    byJob.set(job, run);
  }
  const batches: NumberedKineticPiece[][][] = [];
  for (const run of byJob.values()) {
    const prev = batches.at(-1);
    const prevCount = prev ? prev.reduce((n, g) => n + g.length, 0) : Infinity;
    if (prev && prevCount + run.length <= MAX_NEW_PIECES_PER_STEP && prev.every(g => singleJob(g) === singleJob(run))) prev.push(run);
    else batches.push([run]);
  }
  if (withMotor && batches.length === 0) batches.push([]);
  return batches;
}

/** "#46-51": runs of consecutive piece numbers; a gap starts a new range ("#36-37, #44-45"). */
function numbersRange(nums: number[]): string {
  const sorted = [...nums].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(j > i ? `#${sorted[i]}-${sorted[j]}` : `#${sorted[i]}`);
    i = j;
  }
  return out.join(', ');
}
/** One line per shape: "#46-51  83 mm each, 6 galloping wire horses", "#55  190 mm  shoulder axle". */
function kineticShapeLines(nums: number[], kpByNum: Map<number, NumberedKineticPiece>): string[] {
  const groups = new Map<string, NumberedKineticPiece[]>();
  for (const n of [...nums].sort((a, b) => a - b)) {
    const kp = kpByNum.get(n);
    if (!kp) continue;
    const key = kp.shapeKey;
    const list = groups.get(key) ?? [];
    list.push(kp);
    groups.set(key, list);
  }
  const lines: string[] = [];
  // A wound eye says the bit it is wound on, the same way the mat label does: "27 mm each on 2.1 mm bit".
  const onBit = (k: NumberedKineticPiece) =>
    k.kind === 'wound-eye' && k.mandrelDiaMm !== undefined
      ? k.mandrelDiaMm >= 14 ? ` on the ${Math.round(k.mandrelDiaMm)} mm dowel` : ` on ${k.mandrelDiaMm.toFixed(1)} mm bit`
      : '';
  for (const group of groups.values()) {
    const first = group[0];
    const name = keepPartCapitals(plainKineticName(plainShapeName(first.name))) || (/^brass ring\b/i.test(first.name) ? 'brass ring' : '');
    if (group.length === 1) {
      const bit = onBit(first);
      lines.push(bit ? `#${first.number}  ${shortMm(first.cutLengthMm)}${bit}  ${name}` : `${kpLine(first)}`);
    } else {
      const each = group.every(k => shortMm(k.cutLengthMm) === shortMm(first.cutLengthMm));
      const len = each ? `${shortMm(first.cutLengthMm)} each` : shortMm(Math.min(...group.map(k => k.cutLengthMm)));
      const named = name ? `, ${group.length} ${pluralPhrase(name, group.length)}` : `, ${group.length}`;
      lines.push(`${numbersRange(group.map(k => k.number))}  ${len}${onBit(first)}${named}`);
    }
  }
  return lines;
}

/** The job a loose wire is: its plain name, else its wire size and length (unplanted pieces have no name). */
function singleJob(group: NumberedKineticPiece[]): string {
  return plainKineticTitle(group[0].name) || group[0].shapeKey;
}

function chunkArray<T>(items: T[], maxPerChunk: number): T[][] {
  if (items.length <= maxPerChunk) return items.length ? [items] : [];
  const count = Math.ceil(items.length / maxPerChunk);
  const size = Math.ceil(items.length / count);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function pieceCentreXY(piece: Piece): [number, number] {
  const n = piece.corners.length || 1;
  let sx = 0, sy = 0;
  for (const c of piece.corners) { sx += c[0]; sy += c[1]; }
  return [sx / n, sy / n];
}

function sculptureCentreXY(built: Built): [number, number] {
  if (!built.parts.length) return [0, 0];
  let sx = 0, sy = 0;
  for (const p of built.parts) { sx += (p.box[0] + p.box[1]) * 0.5; sy += (p.box[2] + p.box[3]) * 0.5; }
  return [sx / built.parts.length, sy / built.parts.length];
}

function framePiecesOf(pieces: Piece[]): Piece[] {
  const closedRing = pieces.filter(p => p.kind === 'gnd' && p.closed);
  if (closedRing.length > 0) return closedRing;
  const archFeet = pieces.filter(p => p.kind === 'gnd' && hasFoot(p) && !hasPin(p) && p.joints.filter(j => j.foot).length >= 2);
  const touchedByArches = new Set(archFeet.flatMap(p => p.joints.flatMap(j => j.pieces)));
  const spineRails = pieces.filter(p => p.kind === 'gnd' && touchedByArches.has(p.number) && !hasFoot(p) && !hasPin(p) && isLevel(p));
  if (spineRails.length > 0 || archFeet.length > 0) {
    return [...spineRails.sort((a, b) => b.cutLength - a.cutLength), ...archFeet];
  }
  return pieces.filter(p => hasFoot(p) && !hasPin(p));
}

/** A ground drop with no legs of its own soldered before the parts it lands on are placed belongs in the late group. */
function isPlaceableGround(piece: Piece, legs: LegConnection[]): boolean {
  const onLegs = legs.filter(l => l.reachesPieces.includes(piece.number));
  return piece.kind === 'gnd' && !piece.insulated && onLegs.length > 0;
}

function orderRemainingPieces(
  spec: Spec,
  built: Built,
  all: Piece[],
  frame: Piece[],
  legs: LegConnection[],
): Piece[] {
  const placed = new Set(frame.map(p => p.number));
  const left = all.filter(p => !placed.has(p.number));
  const [cx, cy] = sculptureCentreXY(built);

  const touchesSensitive = (piece: Piece) =>
    piece.joints.some(j =>
      j.pins.some(pin => isHeatSensitivePart(spec, pin.part)) ||
      j.legs.some(leg => isHeatSensitivePart(spec, leg.part)),
    ) ||
    legs.some(l => l.reachesPieces.includes(piece.number) && isHeatSensitivePart(spec, l.part));

  const radiusFromCenter = (piece: Piece) => {
    const [px, py] = pieceCentreXY(piece);
    return Math.hypot(px - cx, py - cy);
  };
  const topZ = (piece: Piece) => Math.max(...heights(piece));
  const isGndDrop = (piece: Piece) => piece.kind === 'gnd' && !hasPin(piece);
  const canAttach = (piece: Piece) =>
    piece.joints.some(j => j.pins.length > 0 || j.legs.length > 0 || j.foot || j.pieces.some(n => placed.has(n)));

  const ordered: Piece[] = [];
  while (left.length > 0) {
    const ready = left.filter(canAttach);
    const pool = ready.length > 0 ? ready : left;
    pool.sort((a, b) => {
      const sensDiff = Number(touchesSensitive(a)) - Number(touchesSensitive(b));
      if (sensDiff !== 0) return sensDiff;
      const gndDiff = Number(b.kind === 'gnd' || b.kind === SUPPORT) - Number(a.kind === 'gnd' || a.kind === SUPPORT);
      if (gndDiff !== 0) return gndDiff;
      const dropDiff = Number(isGndDrop(b)) - Number(isGndDrop(a));
      if (dropDiff !== 0) return dropDiff;
      const rDiff = radiusFromCenter(a) - radiusFromCenter(b);
      if (Math.abs(rDiff) > 2.0) return rDiff;
      return topZ(a) - topZ(b);
    });
    const next = pool[0];
    left.splice(left.indexOf(next), 1);
    placed.add(next.number);
    ordered.push(next);
  }
  return ordered;
}

function renumberAll(
  order: Piece[],
  legs: LegConnection[],
  directs: DirectJoin[],
): { pieces: Piece[]; legConnections: LegConnection[]; directJoins: DirectJoin[] } {
  const map = new Map(order.map((p, i) => [p.number, i + 1]));
  const pieces = order.map(piece => ({
    ...piece,
    number: map.get(piece.number)!,
    joints: piece.joints.map(j => ({
      ...j,
      pieces: j.pieces.map(n => map.get(n)!).sort((a, b) => a - b),
    })),
  }));
  const legConnections = legs.map(leg => ({
    ...leg,
    reachesPieces: leg.reachesPieces.map(n => map.get(n)!).sort((a, b) => a - b),
  }));
  const directJoins = directs.map(dj => ({
    ...dj,
    reachesPieces: dj.reachesPieces.map(n => map.get(n)!).filter(n => n !== undefined).sort((a, b) => a - b),
  }));
  return { pieces, legConnections, directJoins };
}

/** Finds the physical part sitting directly atop a support post or stand leg using 3D distance to its bounding box. */
export function supportedPartOf(
  corners: readonly V3[],
  built: Built,
  maxDistMm = 14,
): Built['parts'][number] | undefined {
  if (!corners.length || !built.parts.length) return undefined;
  let topPt = corners[0];
  for (const c of corners) if (c[2] > topPt[2]) topPt = c;
  let best: Built['parts'][number] | undefined;
  let bestDist = Infinity;
  for (const bp of built.parts) {
    const [x0, x1, y0, y1, z0, z1] = bp.box;
    const dx = Math.max(0, x0 - topPt[0], topPt[0] - x1);
    const dy = Math.max(0, y0 - topPt[1], topPt[1] - y1);
    const dz = Math.max(0, z0 - topPt[2], topPt[2] - z1);
    const d = Math.hypot(dx, dy, dz);
    if (d < bestDist) {
      bestDist = d;
      best = bp;
    }
  }
  return bestDist <= maxDistMm ? best : undefined;
}

/** "73 mm  battery minus tab to #1": the piece number, its cut length, and what its ends join. */
type PieceLine = { text: string; spare: string; what: string };

function endName(
  joint: Joint | undefined,
  piece: Piece,
  spec: Spec,
  built: Built,
  parts: Parts,
  knownParts: ReadonlySet<string>,
  knownPieces: ReadonlySet<number>,
  allDirectJoins: readonly DirectJoin[],
  allLegs: readonly LegConnection[],
  supportUnplaced: string[],
): string {
  if (!joint) return '';
  const activePins = joint.pins.filter(pin => knownParts.has(pin.part));
  if (activePins.length) return listWords(activePins.map(endPinName));
  const activeLegs = joint.legs.filter(leg => knownParts.has(leg.part));
  if (activeLegs.length) return listWords(activeLegs.map(leg => pieceEndName(spec, parts, { part: leg.part, pin: leg.pin })));
  // A wire end that meets another wire already on the table (or in this step) names that wire by number;
  // a wire that comes later is named on its own line when it arrives.
  const joinedPieces = joint.pieces.filter(n => n !== piece.number && knownPieces.has(n));
  if (joinedPieces.length) return joinedPieces.sort((a, b) => a - b).map(n => `#${n}`).join(' ');
  // The end meets a wire that is not on the table yet: that wire's own line names this joint when it arrives.
  if (joint.pieces.some(n => n !== piece.number)) return '';

  for (const dj of allDirectJoins) {
    if (!dj.reachesPieces.includes(piece.number)) continue;
    const nearEnd = dj.corners.some(c => distanceBetween(c, joint.point) < 2.8);
    if (!nearEnd) continue;
    if (dj.pins.length) return listWords(dj.pins.map(endPinName));
    const otherPcs = dj.reachesPieces.filter(n => n !== piece.number && knownPieces.has(n));
    if (otherPcs.length) return otherPcs.map(n => `#${n}`).join(' ');
  }
  for (const leg of allLegs) {
    if (!leg.reachesPieces.includes(piece.number)) continue;
    const tip = leg.corners[leg.corners.length - 1];
    if (tip && distanceBetween(tip, joint.point) < 2.8) {
      const knownLegPieces = leg.reachesPieces.filter(n => n !== piece.number && knownPieces.has(n));
      return knownLegPieces.map(n => `#${n}`).join(' ') || (leg.reachesPieces.includes(piece.number) && leg.reachesPieces.every(n => n === piece.number) ? pieceEndName(spec, parts, { part: leg.part, pin: leg.pin }) : '');
    }
  }
  if (joint.pins.length > 0) return listWords(joint.pins.map(endPinName));
  if (joint.legs.length > 0) return listWords(joint.legs.map(leg => pieceEndName(spec, parts, { part: leg.part, pin: leg.pin })));
  if (joint.foot) return 'table';
  if (supportUnplaced.length) return shortName(supportUnplaced[0]);
  const nearPart = supportedPartOf([joint.point], built, 24);
  if (nearPart) return shortName(plainPartName(spec, nearPart.id, parts));
  return shortName(plainNetName(spec, built, piece.net, parts));

  function endPinName(pin: { part: string; pin: string }): string {
    const sp = spec.parts.find(p => p.id === pin.part);
    if (sp && !sp.header_pins && parts[sp.type]?.exit_style === 'vertical' && !isResistorPart(sp)) {
      return `hole ${plainPinName(sp, pin.pin, true)} on ${shortName(plainPartName(spec, pin.part, parts))}`;
    }
    return pieceEndName(spec, parts, pin);
  }
}

/** The nearest pin on this net, used when a joint sits on another piece (it names what the wire really joins). */
function jointNetPins(spec: Spec, piece: Piece, built: Built, parts: Parts, joint: Joint): string {
  const specNet = spec.nets.find(n => n.name === piece.net);
  if (!specNet) return '';
  let best: { part: string; pin: string } | undefined;
  let bestD = Infinity;
  for (const [partId, pin] of specNet.pins) {
    const pt = pinPoint(built, parts, { part: partId, pin }, spec);
    if (!pt) continue;
    const d = distanceBetween(pt, joint.point);
    if (d < bestD) { bestD = d; best = { part: partId, pin }; }
  }
  if (!best || bestD > 18) return '';
  return pieceEndName(spec, parts, best);
}

function describePieceLine(
  piece: Piece,
  spec: Spec,
  built: Built,
  parts: Parts,
  knownParts: ReadonlySet<string>,
  knownPieces: ReadonlySet<number>,
  allDirectJoins: readonly DirectJoin[],
  allLegs: readonly LegConnection[],
): PieceLine {
  const length = shortMm(piece.cutLength);
  const head = `#${piece.number}  ${length}`;
  const ordered = [...piece.joints].sort((a, b) => a.distance - b.distance);
  const supportUnplaced = () => {
    const carried = supportedPartOf(piece.corners, built, 18);
    if (!carried) return [];
    const name = shortName(plainPartName(spec, carried.id, parts));
    if (knownParts.has(carried.id)) return [];
    return [name];
  };
  if (piece.kind === SUPPORT) {
    const carried = supportedPartOf(piece.corners, built, 18);
    const who = carried ? shortName(plainPartName(spec, carried.id, parts)) : 'the frame';
    return { text: `${head}  under ${who}`, spare: `${head}  table to ${who}`, what: `${who}` };
  }
  if (piece.closed && piece.bends.length === 0) {
    return { text: `${head}  closed ring`, spare: `${head}  closed ring, solder the ends together`, what: 'closed ring' };
  }
  const endA = ordered.find(j => j.end === 'A') ?? ordered[0];
  const endB = ordered.find(j => j.end === 'B') ?? ordered[ordered.length - 1];
  const mids = ordered.filter(j => j !== endA && j !== endB && (
    j.pins.some(p => knownParts.has(p.part)) ||
    j.legs.some(l => knownParts.has(l.part)) ||
    j.pieces.some(n => knownPieces.has(n) && n !== piece.number)
  ));
  const name = (j: Joint | undefined) => endName(j, piece, spec, built, parts, knownParts, knownPieces, allDirectJoins, allLegs, supportUnplaced());
  const aTxt = name(endA);
  const bTxt = endB && endB !== endA ? name(endB) : '';
  const midNames = mids.flatMap(m => [
    ...m.pins.filter(p => knownParts.has(p.part)).map(endPinName),
    ...m.pieces.filter(n => knownPieces.has(n) && n !== piece.number).map(n => `#${n}`),
  ]);
  const midTxt = midNames.length ? `, joins ${[...new Set(midNames)].join(', ')}` : '';
  const joinEnds = (a: string, b: string) => (a && b && b !== a ? `${a} to ${b}` : a || b);
  const endPart = `${joinEnds(aTxt, bTxt)}${midTxt}${piece.insulated ? ', sleeve' : ''}`;
  const bareEnd = `${joinEnds(aTxt, bTxt)}${midTxt}`;
  const text = `${head}  ${endPart}`;
  const spare = `${head}  ${bareEnd}${piece.insulated ? ', fit sleeve' : ''}${aTxt === 'table' || bTxt === 'table' ? `, stand on the table at ${shortMm(Math.max(0, Math.max(...heights(piece)) - piece.diameter / 2 - tableHeight(built)))}` : ''}`;
  return { text, spare, what: `${bareEnd}` };

  function endPinName(pin: { part: string; pin: string }): string {
    const sp = spec.parts.find(p => p.id === pin.part);
    if (sp && !sp.header_pins && parts[sp.type]?.exit_style === 'vertical' && !isResistorPart(sp)) {
      return `hole ${plainPinName(sp, pin.pin, true)} on ${shortName(plainPartName(spec, pin.part, parts))}`;
    }
    return pieceEndName(spec, parts, pin);
  }
}

function legLine(l: LegConnection, spec: Spec, parts: Parts): string {
  const sp = spec.parts.find(p => p.id === l.part)!;
  let dest = l.reachesPieces.length
    ? l.reachesPieces.map(n => `#${n}`).join(' ')
    : listWords(l.reachesPins.map(rp => pieceEndName(spec, parts, rp)));
  if (!dest) {
    const netPins = spec.nets.find(n => n.name === l.net)?.pins.filter(([p, pin]) => p !== l.part || pin !== l.pin) ?? [];
    dest = listWords(netPins.map(([part, pin]) => pieceEndName(spec, parts, { part, pin })));
  }
  return `Bend ${shortName(plainPartName(spec, l.part, parts))} ${plainPinName(sp, l.pin, true)} to ${dest} (${shortMm(l.totalLegLengthMm)})`;
}

function directLine(dj: DirectJoin, spec: Spec, parts: Parts): string {
  const pinStr = listWords(dj.pins.map(p => pieceEndName(spec, parts, p)));
  const pcStr = dj.reachesPieces.length ? dj.reachesPieces.map(n => `#${n}`).join(' ') : '';
  if (dj.method === 'bent-leg') {
    return `Bend ${pinStr || 'the part leg'} over to ${pcStr || 'the wire'}`;
  }
  return pinStr && pcStr ? `Solder ${pinStr} straight to ${pcStr}` : `Solder ${pinStr || pcStr} together`;
}

/** One line for a left-over leg or direct join: fits the step's piece/part lines. */

function groupWireSteps(pieces: Piece[], maxGroups: number, maxPerStep = MAX_NEW_PIECES_PER_STEP): Piece[][] {
  if (!pieces.length) return [];
  const minGroupsNeeded = Math.ceil(pieces.length / maxPerStep);
  const target = Math.max(minGroupsNeeded, Math.min(pieces.length, maxGroups));
  if (pieces.length <= target) return pieces.map(p => [p]);
  const perGroup = Math.min(maxPerStep, Math.ceil(pieces.length / target));
  const groups: Piece[][] = [];
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    const prev = groups.at(-1);
    const sameSleeve = prev && Boolean(prev[0].insulated) === Boolean(piece.insulated);
    const hasRoom = prev && prev.length < maxPerStep;
    const canMerge =
      hasRoom &&
      sameSleeve &&
      (prev.length < perGroup || (groups.length >= target && prev.length < maxPerStep));
    if (canMerge) prev.push(piece);
    else groups.push([piece]);
  }
  return groups;
}

/** Wires joined to each other (an end on a wire, a solder drop, a leg reaching two wires) are made in one step. */
function wireBundles(pieces: Piece[], legs: readonly LegConnection[], directs: readonly DirectJoin[]): Piece[][] {
  const byNum = new Map(pieces.map(p => [p.number, p]));
  const parent = new Map<number, number>();
  const find = (n: number): number => {
    let r = n;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(n, r);
    return r;
  };
  const link = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
  };
  for (const p of pieces) parent.set(p.number, p.number);
  for (const p of pieces) {
    for (const j of p.joints) for (const n of j.pieces) if (n !== p.number && byNum.has(n)) link(p.number, n);
  }
  const linkAll = (nums: readonly number[]) => {
    const here = nums.filter(n => byNum.has(n));
    for (let i = 1; i < here.length; i++) link(here[0], here[i]);
  };
  for (const dj of directs) linkAll(dj.reachesPieces);
  for (const l of legs) if (l.reachesPieces.length > 1) linkAll(l.reachesPieces);
  const groups = new Map<number, Piece[]>();
  for (const p of pieces) {
    const root = find(p.number);
    const list = groups.get(root) ?? [];
    list.push(p);
    groups.set(root, list);
  }
  return [...groups.values()].map(list => list.sort((a, b) => a.number - b.number)).sort((a, b) => a[0].number - b[0].number);
}

/** Packs wire bundles into step groups of at most `maxPerStep` pieces, never cutting a bundle in half. */
function groupWireBundles(bundles: Piece[][], maxGroups: number, maxPerStep = MAX_NEW_PIECES_PER_STEP): Piece[][] {
  const total = bundles.reduce((sum, b) => sum + b.length, 0);
  if (total === 0) return [];
  const minGroups = Math.ceil(total / maxPerStep);
  const target = Math.max(minGroups, Math.min(bundles.length, maxGroups));
  if (bundles.length <= target) return bundles;
  const perGroup = Math.max(1, Math.ceil(total / target));
  const groups: Piece[][] = [];
  let cur: Piece[] = [];
  for (const bundle of bundles) {
    if (cur.length > 0 && cur.length + bundle.length > Math.min(perGroup, maxPerStep) && groups.length + 1 < target) {
      groups.push(cur);
      cur = [];
    } else if (cur.length > 0 && cur.length + bundle.length > maxPerStep) {
      groups.push(cur);
      cur = [];
    }
    cur.push(...bundle);
  }
  if (cur.length > 0) groups.push(cur);
  return groups;
}

function circuitPieceToPanelInput(p: Piece): PanelWireInput {
  return {
    id: `c-${p.number}`,
    number: p.number,
    corners: p.corners,
    diameter: p.diameter,
    flat: p.flat,
    closed: p.closed,
    kind: p.closed && p.bends.length === 0 ? 'ring' : p.bends.length > 0 ? 'bent' : 'straight',
    shapeKey: `c|${p.kind}|d=${p.diameter.toFixed(1)}|L=${Math.round(p.cutLength)}|b=${p.bends.length}`,
  };
}

function kineticPieceToPanelInput(kp: NumberedKineticPiece): PanelWireInput {
  return {
    id: kp.id,
    number: kp.number,
    corners: kp.corners,
    diameter: kp.wireDiameterMm,
    flat: kp.flat,
    closed: kp.closed,
    kind: kp.kind,
    shapeKey: kp.shapeKey,
    ringCenter: kp.ringCenter,
    ringAxis: kp.ringAxis,
    ringRadiusMm: kp.ringRadiusMm,
  };
}

/** Builds the unified flat-panel and named-unit assembly plan for any static or moving sculpture. */
export function assemblyOf(design: Design, parts: Parts = {}): Assembly {
  const { spec, built, kineticGuide } = design;
  const isMoving = Boolean(kineticGuide?.covered);
  const hasTabbed18650 = spec.parts.some(isTabbed18650Part);
  const hasHolder18650 = spec.parts.some(p => p.type === 'kc-batteryholder-18650' || p.type === 'holder-18650-open');
  const hasBatteryPower = hasTabbed18650 || hasHolder18650 || spec.parts.some(p => p.type === 'cell18650' || p.type === 'cell18650-bare');
  const fastFuse = fastFusePhrase(spec);
  const tableZ = tableHeight(built);

  // 1. Order circuit pieces (frame -> early passive -> late sensitive) so piece number === order of use.
  const frameUnordered = framePiecesOf(design.pieces);
  const restUnordered = orderRemainingPieces(spec, built, design.pieces, frameUnordered, design.legConnections);
  const firstPass = renumberAll([...frameUnordered, ...restUnordered], design.legConnections, design.directJoins);

  const frame0 = firstPass.pieces.slice(0, frameUnordered.length);
  const rest0 = firstPass.pieces.slice(frameUnordered.length);

  const buildableParts = spec.parts.filter(p => !isCell(spec, p.id) && p.type !== 'power');
  const circuitParts = isMoving ? buildableParts.filter(p => !isMotorPart(spec, p.id)) : buildableParts;
  const motorParts = isMoving ? buildableParts.filter(p => isMotorPart(spec, p.id)).map(p => p.id) : [];

  const passiveParts = circuitParts.filter(p => !isHeatSensitivePart(spec, p.id)).map(p => p.id);
  // The motor is wired like a part of the circuit (its tabs take the first leads), so it is set on the table there too.
  const sensitiveParts = [...circuitParts.filter(p => isHeatSensitivePart(spec, p.id)).map(p => p.id), ...motorParts].sort(
    (a, b) => spec.parts.findIndex(p => p.id === a) - spec.parts.findIndex(p => p.id === b),
  );

  const touchesSensitive = (piece: Piece) =>
    piece.joints.some(j =>
      j.pins.some(pin => isHeatSensitivePart(spec, pin.part)) ||
      j.legs.some(leg => isHeatSensitivePart(spec, leg.part)),
    ) ||
    firstPass.legConnections.some(l => l.reachesPieces.includes(piece.number) && isHeatSensitivePart(spec, l.part)) ||
    firstPass.directJoins.some(dj => dj.reachesPieces.includes(piece.number) && dj.pins.some(pin => isHeatSensitivePart(spec, pin.part)));

  // The short support posts under parts are one "Stand the part legs" step, not wire steps.
  // Front to back, so the stand steps (front legs, then back legs) still take the pieces in number order.
  const meanYOf = (p: Piece) => p.corners.reduce((sum, c) => sum + c[1], 0) / p.corners.length;
  const stands0 = rest0.filter(p => p.kind === SUPPORT).sort((a, b) => meanYOf(a) - meanYOf(b));
  const resting = rest0.filter(p => p.kind !== SUPPORT);
  // Wires that meet each other are one bundle: they are made in the same step, so a wire never names a piece
  // that comes later. A bundle that touches a heat-sensitive part is late as a whole.
  const restingBundles = wireBundles(resting, firstPass.legConnections, firstPass.directJoins);
  const isLate = (p: Piece) => touchesSensitive(p) || isPlaceableGround(p, firstPass.legConnections);
  const earlyBundles = restingBundles.filter(b => !b.some(isLate) && b.every(p => !p.insulated));
  const lateBareBundles = restingBundles.filter(b => b.some(isLate) && b.every(p => !p.insulated));
  const sleevedBundles = restingBundles.filter(b => b.some(p => Boolean(p.insulated)));
  const earlyWires = earlyBundles.flat();
  const lateBareWires = lateBareBundles.flat();
  const sleevedWires = sleevedBundles.flat();
  // Late wires are the wires that land on parts. Order them by the parts they land on, so each step is one job
  // ("Wire the red LEDs and chip") and every line of the step fits its title.
  const lateKnown = new Set(spec.parts.filter(p => p.type !== 'power' && !isMotorPart(spec, p.id)).map(p => p.id));
  const signatureOf = (b: Piece[]) => b.map(p => landingKinds(p, spec, parts, lateKnown, firstPass.legConnections).join('|')).sort().join('|');
  const orderBundles = (bundles: Piece[][]) => [...bundles].sort((a, b) => signatureOf(a).localeCompare(signatureOf(b))).flat();
  const lateBareSorted = orderBundles(lateBareBundles);
  const sleeveSorted = orderBundles(sleevedBundles);
  const lateWires = [...lateBareSorted, ...sleeveSorted];
  const finalOrdered = renumberAll([...frame0, ...stands0, ...earlyWires, ...lateWires], firstPass.legConnections, firstPass.directJoins);

  const allPieces = finalOrdered.pieces;
  const allLegs = finalOrdered.legConnections;
  const allDirectJoins = finalOrdered.directJoins;
  const placedDirectJoins = new Set<DirectJoin>();
  const frameFinal = allPieces.slice(0, frame0.length);
  const standFinal = allPieces.slice(frame0.length, frame0.length + stands0.length);
  const wireFinal = allPieces.slice(frame0.length + stands0.length);
  const earlyFinal = wireFinal.slice(0, earlyWires.length);
  const lateBareFinal = wireFinal.slice(earlyWires.length, earlyWires.length + lateBareSorted.length);
  const sleevedFinal = wireFinal.slice(earlyWires.length + lateBareSorted.length);

  // 2. Number kinetic pieces sequentially right after circuit pieces, in unit order.
  const kineticPieces: NumberedKineticPiece[] = [];
  const colourOf = frameColours(built);
  const colourOfSource = new Map([...(built.kinetic?.stationaryStructures ?? []), ...(built.kinetic?.restPose.movingBodies ?? []), ...(built.kinetic?.bearings ?? [])]
    .map(frame => [frame.id, colourOf(frame)] as const));
  if (kineticGuide) {
    const unitRank = new Map<string, number>();
    unitRank.set('circuit-stand', 0);
    kineticGuide.unitOrder.forEach((u, idx) => unitRank.set(u.id, idx + 1));
    const sorted = [...kineticGuide.pieces].sort((a, b) => {
      const ra = unitRank.get(a.unitId) ?? 99;
      const rb = unitRank.get(b.unitId) ?? 99;
      if (ra !== rb) return ra - rb;
      return a.shapeKey.localeCompare(b.shapeKey) || a.sourcePathIndex - b.sourcePathIndex;
    });
    sorted.forEach((kp, idx) => {
      let cleanName = descriptiveKineticName(kp, built, tableZ, kineticGuide.pieces);
      if (kp.unitId === 'circuit-stand' && /control-panel stand leg/i.test(cleanName)) {
        const carried = supportedPartOf(kp.corners, built, 14);
        if (carried && isTabbed18650Part(carried)) {
          cleanName = kp.kind === 'straight' ? '18650 brass cradle floor skid' : '18650 brass cradle saddle';
        } else {
          cleanName = carried ? `Stand leg under ${plainPartName(spec, carried.id, parts)}` : 'Circuit stand leg';
        }
      }
      kineticPieces.push({ ...kp, name: cleanName, number: allPieces.length + idx + 1, colour: colourOfSource.get(kp.sourceId) ?? 'brass' });
    });
  }

  nameKineticPieces(kineticPieces);

  const units: GuideUnit[] = [];
  const steps: Step[] = [];
  const usedTitles = new Set<string>();
  const usedHeads = new Set<string>();
  const placedPieces: number[] = [];
  const placedKineticPieces: number[] = [];
  const placedParts: string[] = [];
  const placedLegs: LegConnection[] = [];

  /** "555 chip, spacer 12 mm": the sitting height of a part the builder sets on a spacer. */
  const withSpacer = (line: string, id: string, onlyIfTall = false): string => {
    const part = spec.parts.find(p => p.id === id);
    const placed = built.parts.find(p => p.id === id);
    if (!part || !placed || isCell(spec, id)) return line;
    const height = Math.max(0.5, placed.box[4] - tableZ);
    if (onlyIfTall && height < 6) return line;
    return `${line}, spacer ${shortMm(height)}`;
  };

  // A sentence is said once per guide: later steps drop whatever an earlier step already said.
  const saidSentences = new Set<string>();
  const onceOnly = (note: string): string => {
    const kept: string[] = [];
    for (const raw of note.split(/(?<=[.!?])\s+/)) {
      const one = raw.trim();
      if (!one) continue;
      const key = one.replace(/[.!?]$/, '').toLowerCase();
      if (saidSentences.has(key)) continue;
      saidSentences.add(key);
      kept.push(one);
    }
    return kept.join(' ');
  };

  const pushStep = (
    unitSteps: Step[],
    partial: Omit<Step, 'priorPieces' | 'priorKineticPieces' | 'priorParts' | 'priorLegs' | 'newDirectJoins'> & { newDirectJoins?: DirectJoin[] },
  ) => {
    const newDirectJoins = partial.newDirectJoins ?? [];
    for (const dj of newDirectJoins) placedDirectJoins.add(dj);
    const full: Step = {
      ...partial,
      title: plainGuideWording(partial.title),
      note: plainGuideWording(onceOnly(partial.note)),
      pieceLines: partial.pieceLines.map(plainGuideWording),
      partLines: partial.partLines.map(plainGuideWording),
      newDirectJoins,
      priorPieces: [...placedPieces],
      priorKineticPieces: [...placedKineticPieces],
      priorParts: [...placedParts],
      priorLegs: [...placedLegs],
    };
    steps.push(full);
    unitSteps.push(full);
    placedPieces.push(...partial.pieces);
    placedKineticPieces.push(...partial.kineticPieces);
    placedParts.push(...partial.newParts);
    placedLegs.push(...partial.newLegs);
  };

  /* ------------------------------------------------------------------------ */
  /* PART 1: Circuit (for moving sculptures: "Circuit on its frame")          */
  /* ------------------------------------------------------------------------ */

  const frameUnitId = isMoving ? 'circuit-unit' : 'ground-frame';
  const frameUnitName = isMoving ? 'Circuit' : '';
  const circuitUnitId = 'circuit-unit';
  const circuitUnitName = isMoving ? '' : 'Circuit';

  const frameSteps: Step[] = [];
  const circuitSteps: Step[] = [];
  const standKinetic = kineticPieces.filter(kp => kp.unitId === 'circuit-stand');

  // Partition frame wires automatically into flat panel(s) + uprights.
  const framePartition = partitionUnitIntoPanels(frameFinal.map(circuitPieceToPanelInput), 'frame');
  if (frameFinal.length > 0) {
    const isRing = frameFinal.length === 1 && frameFinal[0].closed;
    const frameJoints: V3[] = [];
    for (const p of frameFinal) {
      for (const j of p.joints) {
        if (!j.foot && (j.pieces.some(n => frameFinal.some(f => f.number === n)) || p.closed)) {
          if (!frameJoints.some(pt => distanceBetween(pt, j.point) < 0.2)) frameJoints.push(j.point);
        }
      }
    }
    const frameNums = frameFinal.map(p => p.number);
    const has3DStandUp = !isRing && (framePartition.uprights.length > 0 || frameFinal.some(p => !isLevel(p)));
    const knownParts = new Set<string>();
    const knownPieces = new Set(frameNums);
    pushStep(frameSteps, {
      kind: 'frame',
      unitId: frameUnitId,
      unitName: frameUnitName,
      title: isRing
        ? 'Close the ground ring'
        : frameFinal.length > 1
          ? 'Solder the ground rail'
          : 'Solder the ground frame flat',
      note: has3DStandUp
        ? 'Solder the flat pieces flat first, then stand the arches square on a metal block. Every foot flat on its cross.'
        : isRing ? 'Butt-solder the ends closed. The ring must lie dead flat.' : '',
      holdingAid: has3DStandUp ? 'block' : 'tape',
      pieceLines: frameFinal.map(p => describePieceLine(p, spec, built, parts, knownParts, knownPieces, allDirectJoins, allLegs).text),
      partLines: [],
      pieces: frameNums,
      kineticPieces: [],
      newParts: [],
      newLegs: [],
      joints: frameJoints,
      showSquareBlock: has3DStandUp,
      panel: framePartition.panels[0],
      panelCount: framePartition.panels.length > 0 ? 1 : undefined,
    });
  }
  const targetCircuitSteps = isMoving ? frameSteps : circuitSteps;
  const frameNumberSet = new Set(frameFinal.map(p => p.number));

  {
    type StandRow = { line: string; piece?: number; kinetic?: number; corners: V3[]; points: V3[]; cradle: boolean; board: boolean };
    const rowOfPart = (who: Built['parts'][number] | undefined) => ({
      name: who ? plainPartName(spec, who.id, parts) : 'circuit',
      line: who ? shortName(plainPartName(spec, who.id, parts)) : 'circuit',
      cradle: Boolean(who && isTabbed18650Part(who)),
      board: Boolean(who && /speed board/i.test(plainPartName(spec, who.id, parts))),
    });
    const kineticRows: StandRow[] = standKinetic.map(kp => {
      const part = rowOfPart(supportedPartOf(kp.corners, built, 14));
      return { line: `#${kp.number}  ${shortMm(kp.cutLengthMm)}  under ${part.line}`, kinetic: kp.number, corners: kp.corners, points: kp.joints, cradle: part.cradle, board: part.board };
    });
    const knownAtStart = new Set(frameFinal.map(p => p.number));
    const supportRows: StandRow[] = standFinal.map(p => {
      const part = rowOfPart(supportedPartOf(p.corners, built, 18));
      return { line: describePieceLine(p, spec, built, parts, new Set(), knownAtStart, allDirectJoins, allLegs).text, piece: p.number, corners: p.corners, points: p.joints.filter(j => j.foot || j.pins.length === 0).map(j => j.point), cradle: false, board: part.board };
    });
    const rows = [...kineticRows, ...supportRows];
    const unitStepsFor = isMoving ? frameSteps : circuitSteps;
    const pushStand = (chunk: StandRow[], title: string, alts: string[], mainNote = 'Stand each leg square on its table cross.') => {
      const unit = isMoving ? { id: frameUnitId, name: frameUnitName } : { id: circuitUnitId, name: circuitUnitName };
      pushStep(unitStepsFor, {
        kind: 'frame',
        unitId: unit.id,
        unitName: unit.name,
        title: uniqueTitle(title, usedTitles, ...alts),
        note: `${mainNote}${chunk.some(r => r.board) ? ' Keep 2 mm free air under the speed board pins.' : ''}`,
        holdingAid: 'block',
        pieceLines: chunk.map(r => r.line),
        partLines: [],
        pieces: chunk.flatMap(r => (r.piece === undefined ? [] : [r.piece])),
        kineticPieces: chunk.flatMap(r => (r.kinetic === undefined ? [] : [r.kinetic])),
        newParts: [],
        newLegs: [],
        joints: chunk.flatMap(r => r.points),
        showSquareBlock: true,
      });
    };
    // The battery cradle is one step: its saddle and its floor skids together.
    const cradle = rows.filter(r => r.cradle);
    if (cradle.length > 0) pushStand(cradle, 'Stand the battery cradle', ['Stand the cradle', 'Stand up the battery cradle', 'Set the battery cradle'], 'Stand the cradle square on its table crosses.');
    // All legs under parts are one step. A crowded picture splits by place, front to back, at most eight legs each.
    const meanY = (r: StandRow) => r.corners.reduce((sum, c) => sum + c[1], 0) / r.corners.length;
    const legs = rows.filter(r => !r.cradle).sort((a, b) => meanY(a) - meanY(b));
    const MAX_LEGS_PER_PICTURE = 8;
    const placeTitles: [string, string[], string[]][] = [
      ['Stand the part legs', ['Stand the circuit legs', 'Stand up the part legs'], ['Stand the front part legs', 'Stand up the part legs']],
      ['Stand the front legs', ['Stand the front part legs', 'Stand up the front legs'], ['Stand the front part legs', 'Stand up the front legs']],
      ['Stand the back legs', ['Stand the back part legs', 'Stand up the back legs'], ['Stand the middle legs', 'Stand the middle part legs', 'Stand up the middle legs']],
      ['Stand the back legs', ['Stand the back part legs', 'Stand up the back legs'], ['Stand the back part legs', 'Stand up the back legs']],
    ];
    if (legs.length > 0) {
      const count = Math.ceil(legs.length / MAX_LEGS_PER_PICTURE);
      const per = Math.ceil(legs.length / count);
      for (let i = 0, c = 0; i < legs.length; i += per, c++) {
        const names: [string, string[]][] = count === 1
          ? [[placeTitles[0][0], placeTitles[0][1]]]
          : count === 2 ? [['Stand the front legs', placeTitles[1][2]], ['Stand the back legs', placeTitles[2][2]]]
            : count === 3 ? [['Stand the front legs', placeTitles[1][2]], ['Stand the middle legs', placeTitles[2][2]], ['Stand the back legs', placeTitles[3][2]]]
              : [['Stand the front legs', placeTitles[1][1]], ['Stand the left legs', ['Stand the left part legs', 'Stand up the left legs']], ['Stand the right legs', ['Stand the right part legs', 'Stand up the right legs']], ['Stand the back legs', placeTitles[3][1]]];
        const [title, alts] = names[Math.min(c, names.length - 1)];
        pushStand(legs.slice(i, i + per), title, alts);
      }
    }
  }

  let passivePlaced = false;
  const addPassiveParts = () => {
    if (passivePlaced || passiveParts.length === 0) return;
    passivePlaced = true;

    const passiveSet = new Set(passiveParts);
    const frameNumSet = new Set(frameFinal.map(p => p.number));
    const passiveLegsNow = allLegs.filter(leg =>
      passiveSet.has(leg.part) &&
      (leg.reachesPieces.some(n => frameNumSet.has(n)) ||
        (leg.reachesPieces.length === 0 && leg.reachesPins.length > 0 && leg.reachesPins.every(rp => passiveSet.has(rp.part)))),
    );
    const names = passiveParts.map(id => shortName(plainPartName(spec, id, parts)));
    const legJoints = passiveLegsNow.map(l => l.corners[l.corners.length - 1]);
    const hasBallast = spec.parts.some(p => p.type === 'kc-r-axial-din0414-l11-9');
    pushStep(targetCircuitSteps, {
      kind: 'parts',
      unitId: circuitUnitId,
      unitName: circuitUnitName,
      title: 'Place the resistors and small parts',
      note: `Tape each part over its outline on a spacer of the height on the drawing.${hasBallast ? ' Leave open air under the 2 W resistor.' : ''}`,
      holdingAid: 'spacers',
      pieceLines: [],
      partLines: [
        ...passiveParts.map((id, i) => withSpacer(partLine(id, spec, parts, names[i]), id)),
        ...passiveLegsNow.map(l => legLine(l, spec, parts)),
      ],
      pieces: [],
      kineticPieces: [],
      newParts: passiveParts,
      newLegs: passiveLegsNow,
      joints: legJoints,
    });
  };

  // A step never mixes jobs it cannot name: wires are packed while their parts still fit one six-word title.
  // Wires that meet each other stay together (one bundle is never split).
  const packByJob = (group: Piece[]): Piece[][] => {
    const known = new Set(placedParts);
    const kindsOf = (b: Piece[]) => b.flatMap(p => landingKinds(p, spec, parts, known, allLegs));
    const runs: Piece[][] = [];
    let kinds: string[] = [];
    for (const bundle of wireBundles(group, allLegs, allDirectJoins)) {
      const own = kindsOf(bundle);
      const merged = [...new Set([...kinds, ...own])].sort();
      const last = runs.at(-1);
      const fits = last && last.length + bundle.length <= MAX_NEW_PIECES_PER_STEP && kindTitles(merged).length > 0;
      if (fits) { last.push(...bundle); kinds = merged; }
      else { runs.push([...bundle]); kinds = [...new Set(own)].sort(); }
    }
    return runs;
  };
  const addWireGroupSteps = (groupPieces: Piece[], heatSensitiveStage: boolean, maxSteps: number) => {
    const groups = (groupPieces.length <= MAX_NEW_PIECES_PER_STEP && maxSteps >= groupPieces.length
      ? [groupPieces]
      : groupWireBundles(wireBundles(groupPieces, allLegs, allDirectJoins), maxSteps, MAX_NEW_PIECES_PER_STEP)).flatMap(packByJob);
    for (const group of groups) {
      const groupNumSet = new Set(group.map(p => p.number));
      const knownPieces = new Set([...placedPieces, ...groupNumSet]);
      const knownParts = new Set(placedParts);
      const legsNow = allLegs.filter(leg =>
        !placedLegs.includes(leg) &&
        knownParts.has(leg.part) &&
        leg.reachesPieces.some(n => groupNumSet.has(n)),
      );
      const directsNow = allDirectJoins.filter(dj =>
        !placedDirectJoins.has(dj) &&
        dj.reachesPieces.some(n => groupNumSet.has(n)) &&
        dj.pins.every(p => knownParts.has(p.part)) &&
        dj.reachesPieces.every(n => knownPieces.has(n)),
      );
      const stepJoints: V3[] = [];
      for (const p of group) {
        for (const j of p.joints) {
          const active = !j.foot && (j.pins.some(pin => knownParts.has(pin.part)) || j.pieces.some(n => knownPieces.has(n)) || j.legs.some(l => knownParts.has(l.part)));
          if (active && !stepJoints.some(pt => distanceBetween(pt, j.point) < 0.2)) stepJoints.push(j.point);
        }
      }
      for (const l of legsNow) {
        const end = l.corners[l.corners.length - 1];
        if (!stepJoints.some(pt => distanceBetween(pt, end) < 0.2)) stepJoints.push(end);
      }
      for (const dj of directsNow) {
        const mid = dj.corners[Math.floor(dj.corners.length / 2)];
        if (mid && !stepJoints.some(pt => distanceBetween(pt, mid) < 0.2)) stepJoints.push(mid);
      }

      const first = group[0];
      const nums = group.map(p => p.number);
      const allSleeved = group.every(p => p.insulated);
      const lines = group.map(p => describePieceLine(p, spec, built, parts, knownParts, knownPieces, allDirectJoins, allLegs));
      const mixed = lines[0].what !== lines[lines.length - 1].what || group.length === 1;
      const oneLine = !mixed && group.length > 1;
      const holdingAid: HoldingAid = allSleeved
        ? 'tape'
        : group.every(isLevel)
          ? 'tape'
          : group.some(hasFoot)
            ? 'block'
            : 'third-hand';

      const title = wireTitle(group, lines, allSleeved, frameNumberSet, spec, parts, knownParts, usedTitles, allLegs);
      const note = wireNote(allSleeved, holdingAid, first, tableZ, heatSensitiveStage, spec, group);
      const pieceLines = group.map((p, i) => {
        if (oneLine && i > 0) return `#${p.number}  ${shortMm(p.cutLength)}`;
        if (allSleeved) return `${lines[i].text.replace(/^#\d+/, `#${p.number}`)}`;
        return lines[i].text;
      });
      const partLines = [
        ...directsNow.map(dj => directLine(dj, spec, parts)),
        ...legsNow.map(l => legLine(l, spec, parts)),
      ];

      pushStep(targetCircuitSteps, {
        kind: 'solder',
        unitId: circuitUnitId,
        unitName: circuitUnitName,
        title,
        note,
        holdingAid,
        pieceLines,
        partLines,
        pieces: nums,
        kineticPieces: [],
        newParts: [],
        newLegs: legsNow,
        newDirectJoins: directsNow,
        joints: stepJoints,
        showSquareBlock: holdingAid === 'block',
      });
    }
  };

  // Resistors and small parts go on the table before the first wire that lands on them.
  addPassiveParts();
  if (earlyFinal.length > 0) {
    const maxEarly = spec.parts.length <= 12 ? 2 : 3;
    const earlyGroups = groupWireBundles(wireBundles(earlyFinal, allLegs, allDirectJoins), isMoving ? Math.ceil(earlyFinal.length / MAX_NEW_PIECES_PER_STEP) : Math.max(1, Math.min(earlyFinal.length, maxEarly)));
    for (const group of earlyGroups) addWireGroupSteps(group, false, group.length);
  }

  // Heat-sensitive parts (chips, LEDs, boards, MOSFET, tabbed cell)
  if (sensitiveParts.length > 0) {
    const allKnownParts = new Set([...placedParts, ...sensitiveParts]);
    const knownPieces = new Set(placedPieces);
    const legsToPlaceNow = allLegs.filter(leg =>
      !placedLegs.includes(leg) &&
      allKnownParts.has(leg.part) &&
      (leg.reachesPieces.length === 0 || leg.reachesPieces.every(n => knownPieces.has(n))),
    );
    const directsToPlaceNow = allDirectJoins.filter(dj =>
      !placedDirectJoins.has(dj) &&
      dj.pins.every(p => allKnownParts.has(p.part)) &&
      dj.reachesPieces.every(n => knownPieces.has(n)),
    );
    const hasChip = sensitiveParts.some(id => typeOf(spec, id) === 'ne555' || typeOf(spec, id).startsWith('kc-dip-'));
    const hasLed = sensitiveParts.some(id => typeOf(spec, id) === 'led' || typeOf(spec, id).startsWith('kc-led-') || typeOf(spec, id).startsWith('led-filament-'));
    const hasCellHere = sensitiveParts.some(id => isTabbed18650Part({ type: typeOf(spec, id) }));
    const legJoints = [
      ...legsToPlaceNow.map(l => l.corners[l.corners.length - 1]),
      ...directsToPlaceNow.map(dj => dj.corners[Math.floor(dj.corners.length / 2)]),
    ];
    const cues = [
      ...(hasChip ? ['the chip notch towards pin 1'] : []),
      ...(hasLed ? ['every LED leg as marked'] : []),
    ];
    const title = partsStepTitle(sensitiveParts, spec);
    pushStep(targetCircuitSteps, {
      kind: 'parts',
      unitId: circuitUnitId,
      unitName: circuitUnitName,
      title,
      note: [
        cues.length ? `${sentence(listWords(cues))}.` : '',
        hasCellHere ? 'Glue the battery wrap to its brass cradle.' : '',
      ].filter(Boolean).join(' '),
      holdingAid: 'spacers',
      pieceLines: [],
      partLines: [
        // A motor always states its sitting height: that is the spacer it stands on, however short the spacer is.
        ...sensitiveParts.map(id => withSpacer(partLine(id, spec, parts), id, !isMotorPart(spec, id))),
        ...directsToPlaceNow.map(dj => directLine(dj, spec, parts)),
        ...legsToPlaceNow.map(l => legLine(l, spec, parts)),
      ],
      pieces: [],
      kineticPieces: [],
      newParts: sensitiveParts,
      newLegs: legsToPlaceNow,
      newDirectJoins: directsToPlaceNow,
      joints: legJoints,
    });
  }

  if (lateBareFinal.length > 0) {
    const targetMaxTotal = allPieces.length <= 10 || spec.parts.length <= 12 ? 12 : 18;
    const roomForLate = isMoving
      ? Math.ceil(lateBareFinal.length / MAX_NEW_PIECES_PER_STEP)
      : Math.max(1, targetMaxTotal - steps.length - 2 - (sleevedFinal.length ? 1 : 0));
    addWireGroupSteps(lateBareFinal, true, roomForLate);
  }
  if (sleevedFinal.length > 0) {
    addWireGroupSteps(sleevedFinal, true, Math.ceil(sleevedFinal.length / MAX_NEW_PIECES_PER_STEP));
  }

  const leftoverLegs = allLegs.filter(l => !placedLegs.includes(l));
  const leftoverDirects = allDirectJoins.filter(dj => !placedDirectJoins.has(dj));
  if ((leftoverLegs.length > 0 || leftoverDirects.length > 0) && steps.length > 0) {
    const lastSolder = steps[steps.length - 1];
    lastSolder.newLegs.push(...leftoverLegs);
    for (const l of leftoverLegs) {
      lastSolder.partLines.push(legLine(l, spec, parts));
      lastSolder.joints.push(l.corners[l.corners.length - 1]);
    }
    for (const dj of leftoverDirects) {
      placedDirectJoins.add(dj);
      lastSolder.newDirectJoins.push(dj);
      lastSolder.partLines.push(directLine(dj, spec, parts));
      lastSolder.joints.push(dj.corners[Math.floor(dj.corners.length / 2)]);
    }
    placedLegs.push(...leftoverLegs);
  }

  const plusPieces = allPieces.filter(p => p.kind === 'pwr');
  const gndPieces = allPieces.filter(p => p.kind === 'gnd');
  const meterJoints: V3[] = [];
  if (plusPieces[0]) meterJoints.push(plusPieces[0].corners[0]);
  if (gndPieces[0]) meterJoints.push(gndPieces[0].corners[0]);

  if (!isMoving) {
    const testUnitId = 'test-power';
    const testUnitName = 'First run';
    const testSteps: Step[] = [];

    // The flexible leads of an uncovered moving sculpture (the servo cable of the rocket: from the 3-pin header
    // into the servo grommet): one step naming each wire and both ends, drawn in its own colour.
    const softLines = kineticGuide ? softLeadLines(spec, built, parts, kineticGuide.softWires, kineticGuide.pieces) : [];
    if (softLines.length > 0) {
      const servo = kineticGuide!.softWires.some(sw => /servo/i.test(sw.description));
      pushStep(testSteps, {
        kind: 'bands',
        unitId: testUnitId,
        unitName: testUnitName,
        title: servo ? 'Wire the servo' : 'Wire the flexible leads',
        note: 'Plug each wire into its header pin and lead it into the servo grommet. Keep the loop slack enough to swing.',
        holdingAid: 'none',
        pieceLines: softLines,
        partLines: [],
        pieces: [],
        kineticPieces: [],
        newParts: [],
        newLegs: [],
        joints: [],
      });
    }

    const hasPwrNet = built.nets.some(n => n.kind === 'pwr');
    pushStep(testSteps, {
      kind: 'check',
      unitId: testUnitId,
      unitName: testUnitName,
      title: 'Test for shorts with the meter',
      note: hasPwrNet
        ? 'No steady beep between plus and ground. Each other wire beeps along its own path.'
        : 'No steady beep between any signal wire and ground. Each wire beeps along its own path.',
      holdingAid: 'none',
      pieceLines: [],
      partLines: [],
      pieces: [],
      kineticPieces: [],
      newParts: [],
      newLegs: [],
      joints: meterJoints,
    });

    const cells = spec.parts.filter(p => isCell(spec, p.id));
    pushStep(testSteps, {
      kind: 'power',
      unitId: testUnitId,
      unitName: testUnitName,
      title: 'Power it for the first time',
      note: firstPowerNote(design, fastFuse),
      holdingAid: 'none',
      pieceLines: [],
      partLines: cells.map(c => `Fit the ${shortName(plainPartName(spec, c.id, parts))} last`),
      pieces: [],
      kineticPieces: [],
      newParts: cells.map(c => c.id),
      newLegs: [],
      joints: meterJoints,
    });

    const nonFramePieces = [...standFinal, ...earlyFinal, ...lateBareFinal, ...sleevedFinal];
    const circuitPartition = partitionUnitIntoPanels(nonFramePieces.map(circuitPieceToPanelInput), 'circuit');

    units.push(
      {
        id: frameUnitId,
        name: frameUnitName,
        matLabels: [],
        circuitPieces: frameFinal.map(p => p.number),
        kineticPieces: [],
        partition: framePartition,
        steps: frameSteps,
      },
      {
        id: circuitUnitId,
        name: circuitUnitName,
        matLabels: [],
        circuitPieces: nonFramePieces.map(p => p.number),
        kineticPieces: [],
        partition: circuitPartition,
        steps: circuitSteps,
      },
      {
        id: testUnitId,
        name: testUnitName,
        matLabels: [],
        circuitPieces: [],
        kineticPieces: [],
        partition: partitionUnitIntoPanels([], 'test'),
        steps: testSteps,
      },
    );
  } else {
    /* ---------------------------------------------------------------------- */
    /* PART 2: Moving sculpture: test circuit FIRST, then mechanical units    */
    /* ---------------------------------------------------------------------- */
    const kg = kineticGuide!;

    const disconnectDesc = hasTabbed18650
      ? 'switch off and pull the fuse'
      : hasBatteryPower
        ? 'switch off and remove the cell'
        : 'unplug USB-C';
    const testPowerDesc = hasTabbed18650
      ? 'Fit the fuse or clip 3.7 V, switch on.'
      : hasBatteryPower
        ? 'Fit fuse and cell or clip 3.7 V, switch on.'
        : 'Plug in 5 V USB-C.';
    pushStep(frameSteps, {
      kind: 'check',
      unitId: 'circuit-unit',
      unitName: 'Circuit on its frame',
      title: 'Test the circuit with power',
      note: `No beep plus to ground. ${sentence(testPowerDesc)} See every LED light, then ${disconnectDesc}.`,
      holdingAid: 'none',
      pieceLines: [],
      partLines: [],
      pieces: [],
      kineticPieces: [],
      newParts: [],
      newLegs: [],
      joints: meterJoints,
    });

    const circuitUnitPartition = partitionUnitIntoPanels(
      [...allPieces.map(circuitPieceToPanelInput), ...standKinetic.map(kineticPieceToPanelInput)],
      'circuit',
    );
    units.push({
      id: 'circuit-unit',
      name: 'Circuit',
      matLabels: [],
      circuitPieces: allPieces.map(p => p.number),
      kineticPieces: standKinetic.map(kp => kp.number),
      partition: circuitUnitPartition,
      steps: frameSteps,
    });

    // The joints a step with these pieces makes: a joint point lies on one of the pieces (a lap joint sits a
    // little off the wire's centre line: the dot goes on the wire) or on one of the piece's own ends.
    const jointsNearPieces = (joints: V3[], nums: number[], kpByNum: Map<number, NumberedKineticPiece>): V3[] => {
      const wires = nums.map(n => kpByNum.get(n)).filter((w): w is NumberedKineticPiece => Boolean(w));
      const out: V3[] = [];
      for (const j of joints) {
        let best: V3 | undefined;
        let bestD = Infinity;
        for (const w of wires) {
          const p = nearestPointOnPolyline(j, w.corners);
          const d = distanceBetween(p, j);
          if (d < bestD) { bestD = d; best = p; }
        }
        if (best && bestD < 1.0) out.push(best);
        else if (wires.some(w => w.joints.some(wj => distanceBetween(wj, j) < 1.0))) out.push(j);
      }
      return out;
    };

    // Light sticks and resistors mounted on the moving parts: they are fitted before the wires soldered to them.
    type MountedItem = {
      id: string; type: string; label: string; contacts: V3[];
      pos: V3; rot: V3; plus?: V3; ground?: V3; bodyId: string; name: string;
    };
    const mountedItems: MountedItem[] = (built.kinetic?.restPose.movingBodies ?? []).flatMap(body => [
      ...(body.mountedLeds ?? []).map((led): MountedItem => ({
        id: led.id,
        type: led.partType ?? 'led',
        label: led.label ?? '',
        contacts: [led.plusContactPoint, led.groundContactPoint, led.position].filter((p): p is V3 => Array.isArray(p)),
        pos: led.position,
        rot: led.rotationDeg ?? [0, 0, 0],
        plus: led.plusContactPoint,
        ground: led.groundContactPoint,
        bodyId: body.id,
        name: '',
      })),
      ...(body.mountedParts ?? []).map((part): MountedItem => ({
        id: part.id,
        type: part.partType,
        label: part.label ?? '',
        contacts: [part.position].filter((p): p is V3 => Array.isArray(p)),
        pos: part.position,
        rot: part.rotationDeg ?? [0, 0, 0],
        bodyId: body.id,
        name: '',
      })),
    ]);
    const unitOfMounted = new Map<string, string>();
    for (const item of mountedItems) {
      let best = { d: Infinity, unit: '' };
      for (const kp of kineticPieces) {
        if (kp.unitId === 'circuit-stand' || kp.unitId === 'circuit-unit') continue;
        if (!kg.unitOrder.some(u => u.id === kp.unitId)) continue;
        for (const c of item.contacts) {
          const d = pointToPolylineDistance(c, kp.corners);
          if (d < best.d) best = { d, unit: kp.unitId };
        }
      }
      if (best.unit) unitOfMounted.set(item.id, best.unit);
    }
    const mountedLine = (item: MountedItem): string => {
      const label = item.label.trim();
      if (item.type.startsWith('led-filament-')) {
        const size = /^([\d.]+)\s*mm/.exec(label)?.[1] ?? parts[item.type]?.name?.replace(/^Light stick\s*/i, '').replace(/\s*mm$/, '') ?? '';
        return size ? `${size} mm 3 V COB light stick` : 'COB light stick';
      }
      if (isResistorPart({ type: item.type })) {
        const val = /^(\d+(?:\.\d+)?)\s*([kKmM])?/.exec(label);
        return val ? (val[2] ? `${val[1]}${val[2].toLowerCase()} ohm resistor` : `${val[1]} ohm resistor`) : 'resistor';
      }
      return baseLibName(item.type, item.label);
    };
    const baseLibName = (type: string, label: string): string => (label || parts[type]?.name || 'part').toLowerCase();
    for (const item of mountedItems) item.name = mountedLine(item);

    const bearingsCovered = new Set<string>();
    const addMechanicalUnit = (
      unitDef: { id: string; name: string; stage: string; intro?: string },
      unitKPieces: NumberedKineticPiece[],
    ) => {
      const unitSteps: Step[] = [];
      const priorKineticBeforeUnit = [...placedKineticPieces];
      const priorPartsBeforeUnit = [...placedParts];
      const partition = partitionUnitIntoPanels(unitKPieces.map(kineticPieceToPanelInput), unitDef.id);
      // The unit's own pieces by number; lookups across units use allKpByNum.
      const kpByNum = new Map(unitKPieces.map(kp => [kp.number, kp]));
      const allKpByNum = new Map(kineticPieces.map(kp => [kp.number, kp]));
      const unitArrows = kg.arrows.filter(a => a.unitIds.includes(unitDef.id));

      // 1. Flat panels first, equal and mirrored panels together ("make 8").
      const panelGroups = new Map<string, FlatPanel[]>();
      for (const panel of partition.panels) {
        const list = panelGroups.get(panel.shapeKey) ?? [];
        list.push(panel);
        panelGroups.set(panel.shapeKey, list);
      }
      const distinctGroups = [...panelGroups.values()];
      // A flat panel is named by what it makes; two panels of the same name ("bird body") are told apart by
      // their place in making them ("the first bird body", "the second bird body").
      const panelLabels = new Map<FlatPanel, string>();
      const subjectSeen = new Map<string, number>();
      for (const group of distinctGroups) {
        const subject = panelSubject(group[0], kpByNum, unitDef.name);
        const k = (subjectSeen.get(subject) ?? 0) + 1;
        subjectSeen.set(subject, k);
        const label = k === 1 ? `the ${subject}` : `the ${ordinalWord(k)} ${subject}`;
        for (const panel of group) panelLabels.set(panel, label);
      }
      const pushPanelStep = (batch: FlatPanel[][], bIdx: number) => {
        const allPanels = batch.flat();
        const allNums = allPanels.flatMap(p => p.pieceNumbers);
        const allFlatJoints = allPanels.flatMap(p => p.flatJoints);
        const repeated = batch.length === 1 && batch[0].length > 1;
        const firstGroup = batch[0];
        // The title names what is made: "the walking beam and horsehead panel", "the post and crank bearings panels".
        const subjectOf = (panel: FlatPanel) => panelSubject(panel, kpByNum, unitDef.name);
        const plainSubject = subjectOf(firstGroup[0]);
        // The title says what is made, never "panel": "Solder the two wheel rings" (two the same), "Solder the
        // walking beam and horsehead", "Solder the radar lattice pedestal and motor wrap" (different panels).
        const copies = repeated ? firstGroup.length : 1;
        const title = batch.length === 1 || repeated
          ? `Solder the ${copies > 1 ? `${numberWord(copies)} ${pluralPhrase(plainSubject, copies)}` : plainSubject}`
          : `Solder the ${unitDef.name.toLowerCase()}`;
        // One line per wire: "*#70 #78 #86" when the same wire is made several times, else one line per shape
        // ("#71-72  27 mm each, 2").
        const pieceLines = repeated
          ? firstGroup[0].pieceNumbers.map((n, i) =>
              `*${firstGroup.map(p => `#${p.pieceNumbers[i]}`).join(' ')}  ${shortMm(kpByNum.get(n)?.cutLengthMm ?? 0)}`)
          : kineticShapeLines(allPanels.flatMap(p => p.pieceNumbers), kpByNum);
        pushStep(unitSteps, {
          kind: 'panel',
          unitId: unitDef.id,
          unitName: unitDef.name,
          title: uniqueTitle(title, usedTitles, `Solder the ${plainSubject}`, `Solder the flat ${plainSubject}`, `Solder the ${pluralPhrase(plainSubject, 2)}`),
          note: panelNote(batch, allPanels.length),
          holdingAid: 'tape',
          pieceLines,
          partLines: [],
          pieces: [],
          pieceTitles: pieceLabels(allPanels.flatMap(p => p.pieceNumbers), allKpByNum, unitDef.name),
          kineticPieces: allNums,
          newParts: [],
          newLegs: [],
          joints: allFlatJoints,
          panel: allPanels[0],
          panelCount: repeated ? allPanels.length : 1,
          arrows: unitArrows.length > 0 && bIdx === 0 ? unitArrows : undefined,
        });
      };

      if (distinctGroups.length > 2) {
        const batches: FlatPanel[][][] = [];
        for (const grp of distinctGroups) {
          const grpPieces = grp.reduce((s, p) => s + p.pieceNumbers.length, 0);
          const prev = batches.at(-1);
          const prevPieces = prev ? prev.reduce((s, g) => s + g.reduce((a, p) => a + p.pieceNumbers.length, 0), 0) : Infinity;
          if (prev && prevPieces + grpPieces <= MAX_NEW_PIECES_PER_STEP) prev.push(grp);
          else batches.push([grp]);
        }
        batches.forEach((batch, bIdx) => pushPanelStep(batch, bIdx));
      } else {
        for (let i = 0; i < distinctGroups.length; i++) pushPanelStep([distinctGroups[i]], i);
      }

      const isMotorStage = unitDef.stage === 'motor' || (unitDef.stage === 'wheel' && !kg.unitOrder.some(u => u.stage === 'motor'));
      const attachMotorNow = isMotorStage && motorParts.length > 0 && !motorParts.every(id => placedParts.includes(id));
      let motorHandledInRaise = false;

      const touchPointsOfSets = (setA: Iterable<number>, setB: Iterable<number>): V3[] => {
        const pts: V3[] = [];
        const bList = [...setB];
        for (const aNum of setA) {
          const wa = kpByNum.get(aNum);
          if (!wa) continue;
          for (const bNum of bList) {
            if (aNum === bNum) continue;
            const wb = kpByNum.get(bNum);
            if (!wb) continue;
            const tol = Math.max(0.9, (wa.wireDiameterMm + wb.wireDiameterMm) * 0.72);
            for (let i = 0; i < wa.corners.length - 1; i++) {
              const a0 = wa.corners[i], a1 = wa.corners[i + 1];
              for (let j = 0; j < wb.corners.length - 1; j++) {
                const b0 = wb.corners[j], b1 = wb.corners[j + 1];
                const c = segmentClosest3(a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b0[0], b0[1], b0[2], b1[0], b1[1], b1[2]);
                if (c.dist <= tol) {
                  const p: V3 = [c.midX, c.midY, c.midZ];
                  if (!pts.some(q => distanceBetween(p, q) < 1.2)) pts.push(p);
                }
              }
            }
          }
        }
        return pts;
      };

      // 2. Raise steps: multi-panel bodies join one panel at a time with a picture per join.
      if (distinctGroups.length >= 3 && !attachMotorNow) {
        const orderedPanels = distinctGroups.flat();
        const labelOfPanel = panelLabels;
        const assembledInUnit = new Set<number>(orderedPanels[0].pieceNumbers);
        const joined: FlatPanel[] = [orderedPanels[0]];
        const remPanels = orderedPanels.slice(1);
        const remUprights = new Set<number>(partition.uprights);

        while (remPanels.length > 0) {
          let bestIdx = 0;
          let bestDirect: V3[] = [];
          for (let i = 0; i < remPanels.length; i++) {
            const direct = touchPointsOfSets(remPanels[i].pieceNumbers, assembledInUnit);
            if (direct.length > bestDirect.length) { bestDirect = direct; bestIdx = i; }
          }
          const nextPanel = remPanels.splice(bestIdx, 1)[0];
          let bridging: number[] = [];
          let joinPts = bestDirect;

          if (joinPts.length === 0 && remUprights.size > 0) {
            const both: number[] = [];
            const panelOnly: number[] = [];
            for (const u of [...remUprights].sort((a, b) => a - b)) {
              const hitsPanel = touchPointsOfSets([u], nextPanel.pieceNumbers).length > 0;
              const hitsBase = touchPointsOfSets([u], assembledInUnit).length > 0;
              if (hitsPanel && hitsBase) both.push(u);
              else if (hitsPanel) panelOnly.push(u);
            }
            bridging = (both.length ? both : panelOnly).slice(0, MAX_NEW_PIECES_PER_STEP);
            for (const u of bridging) remUprights.delete(u);
            const addedSet = [...nextPanel.pieceNumbers, ...bridging];
            joinPts = [
              ...touchPointsOfSets(addedSet, assembledInUnit),
              ...touchPointsOfSets(bridging, nextPanel.pieceNumbers),
            ];
            const dedup: V3[] = [];
            for (const pt of joinPts) if (!dedup.some(q => distanceBetween(pt, q) < 1.0)) dedup.push(pt);
            joinPts = dedup;
          }

          const baseLabel = labelOfPanel.get(joined[joined.length - 1])!;
          const newLabel = labelOfPanel.get(nextPanel)!;
          const newName = panelSubject(nextPanel, kpByNum, unitDef.name);
          // "Join the two N20 motor wrap posts" (six words at most: "Join the N20 motor wrap posts"), else the
          // next panel stands up: "Raise the cabin oval rib".
          const joinTitle = newLabel !== baseLabel ? `Raise ${newLabel}`
            : `Join the two ${pluralPhrase(newName, 2)}`.split(' ').length <= 6 ? `Join the two ${pluralPhrase(newName, 2)}` : `Join the ${pluralPhrase(newName, 2)}`;
          const plateNames = pieceLabels(nextPanel.pieceNumbers, kpByNum, unitDef.name);
          const pieceLines = [
            ...nextPanel.pieceNumbers.map(n => `#${n}  ${shortMm(kpByNum.get(n)?.cutLengthMm ?? 0)}  ${plateNames[n]}`),
            ...bridging.map(u => kpLine(kpByNum.get(u)!)),
          ];
          pushStep(unitSteps, {
            kind: 'raise',
            unitId: unitDef.id,
            unitName: unitDef.name,
            title: uniqueTitle(joinTitle, usedTitles, `Raise the ${newName}`, `Join the ${newName}`),
            note: `Hold ${newLabel} square against ${baseLabel}, on a metal block. Solder every filled dot.`,
            holdingAid: 'block',
            pieceLines,
            partLines: [],
            pieces: [],
            pieceTitles: plateNames,
            kineticPieces: bridging,
            highlightKineticPieces: [...nextPanel.pieceNumbers],
            assembledKineticPieces: [...priorKineticBeforeUnit, ...assembledInUnit],
            newParts: [],
            newLegs: [],
            joints: joinPts.length ? joinPts : jointsNearPieces(partition.raiseJoints, [...nextPanel.pieceNumbers, ...bridging], kpByNum),
            showSquareBlock: true,
            panel: nextPanel,
          });
          for (const n of nextPanel.pieceNumbers) assembledInUnit.add(n);
          for (const u of bridging) assembledInUnit.add(u);
          joined.push(nextPanel);
        }

        const leftUp = [...remUprights].sort((a, b) => a - b);
        if (leftUp.length > 0) {
          const upChunks = chunkArray(leftUp, MAX_NEW_PIECES_PER_STEP);
          upChunks.forEach(chunkNums => {
            const chunkJoints = [
              ...touchPointsOfSets(chunkNums, assembledInUnit),
              ...touchPointsOfSets(chunkNums, chunkNums),
            ];
            const dedup: V3[] = [];
            for (const pt of chunkJoints) if (!dedup.some(q => distanceBetween(pt, q) < 1.0)) dedup.push(pt);
            const subject = chunkSummary(chunkNums, allKpByNum, unitDef.name).title;
            pushStep(unitSteps, {
              kind: 'raise',
              kineticSubject: subject,
              unitId: unitDef.id,
              unitName: unitDef.name,
              title: uniqueTitle(`Add the ${subject}`, usedTitles, `Solder in the ${subject}`, `Fix the ${subject} in`, `Fit the ${subject}`),
              note: 'Hold each piece square on a metal block and solder every filled dot.',
              holdingAid: 'block',
              pieceLines: chunkNums.map(n => kpLine(kpByNum.get(n)!)),
              partLines: [],
              pieces: [],
              pieceTitles: pieceLabels(chunkNums, kpByNum, unitDef.name),
              kineticPieces: chunkNums,
              assembledKineticPieces: [...priorKineticBeforeUnit, ...assembledInUnit],
              newParts: [],
              newLegs: [],
              joints: dedup.length ? dedup : jointsNearPieces(partition.raiseJoints, chunkNums, kpByNum),
              showSquareBlock: true,
              arrows: unitArrows.length > 0 ? unitArrows : undefined,
            });
            for (const n of chunkNums) assembledInUnit.add(n);
          });
        }
      } else if (partition.uprights.length > 0 || (partition.panels.length >= 2 && partition.raiseJoints.length > 0)) {
        const upNums = partition.uprights;
        const foldMotor = attachMotorNow && partition.singles.length === 0;
        // All uprights of a unit stand in one step (alike pieces never split across steps).
        const upChunks = upNums.length ? [upNums] : [[]];

        upChunks.forEach((chunkNums, cIdx) => {
          const doMotorHere = foldMotor && cIdx === upChunks.length - 1;
          let motorNote = '';
          if (doMotorHere) {
            motorHandledInRaise = true;
            const motorDrive = built.kinetic!.drive;
            motorNote = motorDrive.driveMechanism === 'direct-gearbox'
              ? `Tuck the ${motorDrive.gearRatioName ?? ''} N20 motor into its wrap, square on the block. Tabs A and B have no polarity.`
              : 'Fit the micro servo in its cradle.';
          }
          // The joints of the pieces this step raises: a joint of another piece (the beam the panel already
          // soldered) is not this step's.
          const chunkJoints = jointsNearPieces(partition.raiseJoints, chunkNums, kpByNum);
          const subject = chunkNums.length ? chunkSummary(chunkNums, allKpByNum, unitDef.name).title : 'frame';
          const motorPartsNow = doMotorHere ? motorParts.filter(id => !placedParts.includes(id)) : [];
          pushStep(unitSteps, {
            kind: doMotorHere ? 'motor' : 'raise',
            kineticSubject: doMotorHere ? undefined : subject,
            unitId: unitDef.id,
            unitName: unitDef.name,
            title: doMotorHere
              ? uniqueTitle('Stand the cradle and fit the motor', usedTitles, 'Stand the wrap and fit the motor')
              : uniqueTitle(`Stand the ${subject}`, usedTitles, ...synonymTitles(['Stand up', 'Raise', 'Set up', 'Hold', 'Mount', 'Fit', 'Stand square', 'Stand upright', 'Put', 'Keep'], subject)),
            note: doMotorHere
              ? motorNote
              : chunkNums.length
                ? 'Hold the uprights square against the base on a metal block. Solder every filled dot.'
                : 'Stand the panels square against a metal block. Solder their meeting corners.',
            holdingAid: 'block',
            pieceLines: chunkNums.map(n => kpLine(kpByNum.get(n)!)),
            partLines: motorPartsNow.map(id => withSpacer(partLine(id, spec, parts), id)),
            pieces: [],
            kineticPieces: chunkNums,
            newParts: motorPartsNow,
            newLegs: [],
            joints: chunkJoints.length ? chunkJoints : (cIdx === 0 ? partition.raiseJoints : []),
            showSquareBlock: true,
            arrows: unitArrows.length > 0 && cIdx === 0 ? unitArrows : undefined,
          });
        });
      }

      // 3. Bearings or single pieces.
      if (unitDef.stage === 'bearing') {
        const singleNums = partition.singles;
        const relevantBearings: KineticBearingGuide[] = kg.bearings.filter(b => !bearingsCovered.has(b.spec.id));
        for (const b of relevantBearings) bearingsCovered.add(b.spec.id);
        // Alike bearings are one step (all 16 slip-contact eyes wind the same way on the same bit).
        const byShape = new Map<string, number[]>();
        for (const n of singleNums) {
          const key = kpByNum.get(n)?.shapeKey ?? String(n);
          const list = byShape.get(key) ?? [];
          list.push(n);
          byShape.set(key, list);
        }
        const shapeGroups = [...byShape.values()].sort((a, b) => a[0] - b[0]);
        shapeGroups.forEach((chunkNums, cIdx) => {
          const first = kpByNum.get(chunkNums[0]);
          const plain = plainKineticTitle(first?.name ?? '');
          const mandrel = first?.mandrelDiaMm;
          const isLarge = mandrel !== undefined && mandrel >= 14;
          const subject = chunkSummary(chunkNums, allKpByNum, unitDef.name).title;
          const title = mandrel === undefined ? `Fit the ${subject}`
            : isLarge ? 'Form the bearing ring'
              : /slip-contact eye/.test(plain) ? 'Wind the bearing eyes'
                : /coupling collar/.test(plain) ? 'Wind the D-shaft collar'
                  : /eyelet slip bearing/.test(plain) ? 'Wind the slip bearings'
                    : `Wind the ${subject}`;
          const bit = mandrel !== undefined ? `${mandrel.toFixed(1)} mm` : '';
          const note = mandrel === undefined ? ''
            : isLarge
              ? `Form it round on the ${Math.round(mandrel)} mm dowel and solder the ends closed. Each shaft must spin freely.`
              : `Two tight turns on the ${bit} drill bit. Solder only the outside tail, never in the bore. Each shaft must spin freely.`;
          const chunkJoints = shapeGroups.length === 1
            ? partition.singleJoints
            : jointsNearPieces(partition.singleJoints, chunkNums, kpByNum);
          pushStep(unitSteps, {
            kind: 'bearing',
            unitId: unitDef.id,
            unitName: unitDef.name,
            title: uniqueTitle(title, usedTitles, 'Wind the bearing eyes', 'Fit the bearings', 'Wind the eye coils'),
            note,
            holdingAid: isLarge ? 'tape' : 'third-hand',
            pieceLines: kineticShapeLines(chunkNums, kpByNum),
            partLines: [],
            pieces: [],
            kineticPieces: chunkNums,
            newParts: [],
            newLegs: [],
            joints: chunkJoints.length ? chunkJoints : (cIdx === 0 ? partition.singleJoints : []),
            arrows: kg.arrows,
          });
        });
      } else if (partition.singles.length > 0 || (attachMotorNow && !motorHandledInRaise)) {
        const singleNums = partition.singles;
        const doMotor = attachMotorNow && !motorHandledInRaise;
        const batches = singleBatches(singleNums.map(n => kpByNum.get(n)!), doMotor);
        batches.forEach((batch, bIdx) => {
          const chunkPieces = batch.flat();
          const chunkNums = chunkPieces.map(p => p.number);
          const isMotorBatch = doMotor && bIdx === batches.length - 1;
          const repeatedShape = batch.length === 1 && batch[0].length > 1;
          const partLines: string[] = [];
          let note = '';
          if (isMotorBatch) {
            const motorDrive = built.kinetic!.drive;
            note = motorDrive.driveMechanism === 'direct-gearbox'
              ? `Tuck the ${motorDrive.gearRatioName ?? ''} N20 motor into its wrap, square on the block. Tabs A and B have no polarity.`
              : 'Fit the micro servo squarely in its cradle.';
            partLines.push(...motorParts.filter(id => !placedParts.includes(id)).map(id => withSpacer(partLine(id, spec, parts), id)));
          } else if (repeatedShape) {
            note = `Bend ${numberWord(batch[0].length)} alike and check them in your hand.${whereTheyGo(chunkPieces, partition.touches)}`;
          }
          // The joints this step makes: the unit's single joints that lie on the batch's pieces; a piece soldered
          // to an upright placed earlier (the stand legs onto their base) shows that joint too.
          let chunkJoints = batches.length === 1
            ? partition.singleJoints
            : jointsNearPieces(partition.singleJoints, chunkNums, kpByNum);
          if (!chunkJoints.some(j => jointsNearPieces([j], chunkNums, kpByNum).length > 0)) {
            const touchJoints = partition.touches.filter(t => chunkNums.includes(t.a) || chunkNums.includes(t.b)).map(t => t.at);
            const near = jointsNearPieces(touchJoints, chunkNums, kpByNum);
            if (near.length > 0) chunkJoints = [...chunkJoints, ...near];
          }
          // A piece that meets no other wire (the stand legs, their tops lapped to the ring fitted next) shows its
          // own declared joints (its ends).
          if (!chunkJoints.some(j => jointsNearPieces([j], chunkNums, kpByNum).length > 0)) {
            const own = chunkNums.flatMap(n => kpByNum.get(n)?.joints ?? []);
            if (own.length > 0) chunkJoints = [...chunkJoints, ...own];
          }
          const hasJoints = chunkJoints.length > 0;
          const summary = chunkSummary(chunkNums, allKpByNum, unitDef.name);
          const label = summary.title;
          const motorPartsNow = isMotorBatch ? motorParts.filter(id => !placedParts.includes(id)) : [];
          pushStep(unitSteps, {
            kind: isMotorBatch ? 'motor' : unitDef.stage === 'wheel' ? 'wheel' : 'solder',
            unitId: unitDef.id,
            unitName: unitDef.name,
            title: isMotorBatch
              ? uniqueTitle('Fit the motor and hub', usedTitles, 'Fit the motor and hub collar')
              : repeatedShape
                ? uniqueTitle(bendTitle(label), usedTitles, ...bendAlts(label))
                : uniqueTitle(`Fit the ${label}`, usedTitles, `Fit the ${label} wires`),
            kineticSubject: isMotorBatch ? undefined : label,
            note,
            holdingAid: isMotorBatch ? 'block' : hasJoints ? 'third-hand' : 'block',
            pieceLines: kineticShapeLines(chunkNums, kpByNum),
            partLines,
            pieces: [],
            pieceTitles: pieceLabels(chunkNums, kpByNum, unitDef.name),
            kineticPieces: chunkNums,
            newParts: motorPartsNow,
            newLegs: [],
            joints: chunkJoints,
            showSquareBlock: isMotorBatch || !hasJoints,
            arrows: unitArrows.length > 0 && bIdx === 0 ? unitArrows : undefined,
          });
        });
      }

      // One step per job: steps that would repeat a title ("Fit the A-frame towers" six times) are merged,
      // never renamed with synonyms. Merged steps list their pieces one line per shape.
      const subjectKey = (st: Step) => (st.kineticSubject ?? '').toLowerCase().replace(/s$/, '');
      const mergedSteps: Step[] = [];
      for (const st of unitSteps) {
        const key = st.kind !== 'panel' && st.kind !== 'bearing' && st.kind !== 'motor' ? subjectKey(st) : '';
        const host = key ? mergedSteps.find(m => subjectKey(m) === key && m.kind !== 'panel' && m.kind !== 'bearing' && m.kind !== 'motor') : undefined;
        if (host) {
          host.kineticPieces = [...new Set([...host.kineticPieces, ...st.kineticPieces])].sort((a, b) => a - b);
          host.joints = [...new Set([...host.joints, ...st.joints].map(j => j.join(',')))].map(j => j.split(',').map(Number) as V3);
          host.pieceLines = kineticShapeLines(host.kineticPieces, kpByNum);
          host.showSquareBlock = Boolean(host.showSquareBlock || st.showSquareBlock);
          host.arrows = host.arrows ?? st.arrows;
          if (!host.note) host.note = st.note;
        } else {
          mergedSteps.push(st);
        }
      }

      // Order the loose steps so each one joins what is already standing: rings and hubs before ribs, the
      // slip ring before its leads. Alike pieces travel together, so this never splits a shape.
      // Panel-join steps (a multi-panel body, one picture per join) keep their join order.
      const joinSteps = mergedSteps.filter(st => st.kind !== 'panel' && (st.highlightKineticPieces?.length ?? 0) > 0);
      const looseSteps = mergedSteps.filter(st => st.kind !== 'panel' && (st.highlightKineticPieces?.length ?? 0) === 0);
      const panelSteps = mergedSteps.filter(st => st.kind === 'panel');
      const baseNums = new Set<number>(priorKineticBeforeUnit);
      for (const st of [...panelSteps, ...joinSteps]) {
        for (const n of [...st.kineticPieces, ...(st.highlightKineticPieces ?? [])]) baseNums.add(n);
      }
      const placedKps = kineticPieces.filter(kp => baseNums.has(kp.number));
      const orderedLoose: Step[] = [];
      const pending = [...looseSteps];
      while (pending.length > 0) {
        let idx = pending.findIndex(st => st.kineticPieces.some(n => kpByNum.has(n) && kineticAnchored(kpByNum.get(n)!, placedKps, built, tableZ)));
        if (idx < 0) idx = 0;
        const st = pending.splice(idx, 1)[0];
        orderedLoose.push(st);
        for (const n of st.kineticPieces) {
          const kp = kpByNum.get(n) ?? allKpByNum.get(n);
          if (kp && !placedKps.some(p => p.number === kp.number)) placedKps.push(kp);
        }
      }
      const mountedHere = mountedItems.filter(it => unitOfMounted.get(it.id) === unitDef.id);
      const mountedSteps: Step[] = [];
      if (mountedHere.length > 0) {
        const counts = new Map<string, number>();
        for (const it of mountedHere) counts.set(mountedLine(it), (counts.get(mountedLine(it)) ?? 0) + 1);
        const sample = mountedSampleOf(mountedHere, kineticPieces, parts);
        // Each line says where the ends are soldered ("plus end to #120, minus end to #96"), from the sample's contacts.
        const endsLine = (item: { id: string; type: string }): string => {
          const ends = sample?.items.find(it => it.id === item.id)?.ends ?? [];
          const named = ends.filter(e => e.piece !== undefined);
          if (named.length === 0) return '';
          if (item.type.startsWith('led-filament-')) {
            const plus = named.find(e => e.plus);
            const minus = named.find(e => !e.plus);
            return [plus ? `plus end to #${plus.piece}` : '', minus ? `minus end to #${minus.piece}` : ''].filter(Boolean).join(', ');
          }
          return `leads to ${[...new Set(named.map(e => `#${e.piece}`))].join(' and ')}`;
        };
        const sampleOf = (line: string) => sample?.items.find(it => it.name === line);
        const partLines = [...counts.entries()].map(([name, n]) => {
          const sampleItem = sampleOf(name);
          const ends = sampleItem ? endsLine(sampleItem) : '';
          const base = n > 1 ? `${name}, ${n} of them` : name;
          return ends ? `${base}: ${ends}` : base;
        });
        const sticks = mountedHere.some(it => it.type.startsWith('led-filament-'));
        const title = sticks ? 'Fit the light sticks and resistors' : 'Fit the mounted parts';
        const note = sample ? 'Test each stick with the meter now, before it hangs.' : '';
        mountedSteps.push({
          kind: 'parts',
          unitId: unitDef.id,
          unitName: unitDef.name,
          title,
          note,
          pieceLines: [],
          partLines,
          holdingAid: 'none',
          pieces: [],
          kineticPieces: [],
          newParts: mountedHere.map(it => it.id),
          newLegs: [],
          newDirectJoins: [],
          joints: [],
          priorPieces: [],
          priorKineticPieces: [...priorKineticBeforeUnit],
          priorParts: [],
          priorLegs: [],
          mountedSample: sample,
          // The one seat / blade behind the stick is shown in strong brass close up (not placed by this step).
          highlightKineticPieces: sample?.pieces ?? [],
        });
      }
      // A raise step's picture shows the panels it joins and its own uprights; the panel joints the first panel
      // already has (soldered flat in its panel step) are not joints this step makes. A joint is a real joint of a
      // piece of the step only when it lies on that piece's own wire (within its wire diameter): a wire passing
      // near is not soldered there.
      for (const st of [...panelSteps, ...joinSteps]) {
        const ownList = [...new Set([...st.kineticPieces, ...(st.highlightKineticPieces ?? [])])];
        const ownKp = ownList.map(n => allKpByNum.get(n) ?? kpByNum.get(n));
        st.joints = st.joints.filter(p => ownList.length === 0 || ownKp.some(kp => {
          return Boolean(kp && (pointToPolylineDistance(p, kp.corners) <= Math.max(0.9, kp.wireDiameterMm) || kp.joints.some(j => distanceBetween(j, p) < 0.8)));
        }));
      }
      // The mounted step comes after the pieces it sits on: every loose step of the unit that carries one of its
      // sample pieces, with the steps before it in the loose order (plus the panels and joins).
      const samplePieces = new Set(mountedSteps.flatMap(st => st.mountedSample?.pieces ?? []));
      // "Build one seat" (bend the seat's wires: the panel step that holds them) comes before the bench close-up,
      // and the close-up before the step that hangs the seats ("Hang the seats"): at the bench the one seat is
      // built complete with its stick, then all eight are hung. When no panel holds the seat's wires, the close-up
      // follows the loose steps that bend them.
      const mountedAfter = samplePieces.size === 0 ? 0 : Math.max(0, orderedLoose.findIndex(st => st.kineticPieces.some(n => samplePieces.has(n))));
      const unitStepsOrdered = [
        ...panelSteps, ...joinSteps, ...orderedLoose.slice(0, mountedAfter), ...mountedSteps, ...orderedLoose.slice(mountedAfter),
      ];
      // What the mounted step joins: the joints where its seat / blade wires lie on the frame wire they are
      // soldered to (the seat middle on the bench, each lead on its wire) and where they meet each other. The
      // step after sees the seat's wires standing.
      for (const st of mountedSteps) {
        const sampleList = st.mountedSample?.pieces ?? [];
        if (sampleList.length === 0) continue;
        const kps = sampleList.map(n => kpByNum.get(n)).filter((kp): kp is NumberedKineticPiece => Boolean(kp));
        // Where the seat / blade was placed: the last step before this one that lists one of its pieces (the panel or
        // raise that bent it, or another unit). Its wires stay on the table and are highlighted in this close-up.
        // The frame wires fitted with the stick are placed by this step: one placed after that step stays where it is,
        // and a wire of the panel made earlier (the lead beside the seat middle, bent flat with the seat) stands too.
        const lastPlaced = (n: number) => unitStepsOrdered.slice(0, unitStepsOrdered.indexOf(st)).reduce((at, o, i) => (
          [...o.kineticPieces, ...(o.highlightKineticPieces ?? [])].includes(n) ? i : at), -1);
        const seatSet = new Set(sampleList);
        const bendAt = new Map(sampleList.map(n => [n, lastPlaced(n)]));
        const unitBend = Math.max(-1, ...bendAt.values());
        // The unit's flat panels with their own 1:1 drawing (a panel made 8 or 16 the same has no drawing of its own):
        // a wire bent flat with the seat stands. A wire of a panel made many the same is the lead the stick is
        // soldered to, and stays for the fitted wires.
        const ownPanels = new Set(partition.panels.filter(p => p.normal[0] === 0 && p.normal[1] === 0).flatMap(p => p.pieceNumbers));
        const inPanel = (n: number) => ownPanels.has(n);
        // The one seat / blade is placed by this bench close-up (the step that bent it flat does not take it).
        const isPlaced = (n: number) => seatSet.has(n) ? true : inPanel(n) || (lastPlaced(n) <= unitBend && lastPlaced(n) >= 0);
        st.carriedKinetic = sampleList.filter(isPlaced);
        const ends = st.mountedSample?.items.flatMap(it => it.ends.map(e => e.piece)).filter((n): n is number => n !== undefined) ?? [];
        for (const n of ends) if (st.kineticPieces.includes(n) && !st.carriedKinetic.includes(n) && !isPlaced(n)) st.carriedKinetic.push(n);
        const pts: V3[] = [];
        const add = (p: V3) => { if (!pts.some(q => distanceBetween(p, q) < 1.2)) pts.push(p); };
        // A frame wire the seat / blade wires lie on or across (the seat middle on the bench #100, the lead on its
        // wire #96 and #88): it stands with the frame and is joined where they meet.
        // The seat / blade wires and the frame wire soldered to them (the lead soldered to the bench #96, the stick
        // leads to #120 / #96 / #88): they meet where the sample's middle lies on the bench or the lead's end reaches
        // its wire. Two wires running side by side across the seat are one joint at their nearest corners.
        // Nearest points of two wires: a corner of one to the nearest segment of the other. Returns that point
        // of the other wire too, where the two are soldered.
        const cornerNear = (a: readonly V3[], b: readonly V3[]) => {
          let best = 1e9;
          let on: V3 = b[0];
          const from = (one: readonly V3[], other: readonly V3[]) => {
            for (const p of one) {
              for (let j = 0; j < other.length - 1; j++) {
                const u = other[j], v = other[j + 1];
                const dx = v[0] - u[0], dy = v[1] - u[1], dz = v[2] - u[2];
                const len2 = dx * dx + dy * dy + dz * dz;
                const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - u[0]) * dx + (p[1] - u[1]) * dy + (p[2] - u[2]) * dz) / len2)) : 0;
                const q: V3 = [u[0] + dx * t, u[1] + dy * t, u[2] + dz * t];
                const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
                if (d < best) { best = d; on = q; }
              }
            }
          };
          from(a, b);
          from(b, a);
          return { d: best, at: on };
        };
        // The seat / blade wires and the frame wire soldered to them (the lead soldered to the bench #96, the stick
        // leads to #120 / #96 / #88): they meet where the sample's wire lies on its frame wire, or (the two wires
        // running side by side across the seat) where their nearest corners face each other, across the part.
        const reach = (kp: NumberedKineticPiece, s: NumberedKineticPiece): V3 | undefined => {
          let best = Infinity;
          let at: V3 | undefined;
          for (let i = 0; i < kp.corners.length - 1; i++) {
            for (let l = 0; l < s.corners.length - 1; l++) {
              const c = segmentClosest3(kp.corners[i][0], kp.corners[i][1], kp.corners[i][2], kp.corners[i + 1][0], kp.corners[i + 1][1], kp.corners[i + 1][2],
                s.corners[l][0], s.corners[l][1], s.corners[l][2], s.corners[l + 1][0], s.corners[l + 1][1], s.corners[l + 1][2]);
              if (c.dist < best) { best = c.dist; at = [c.midX, c.midY, c.midZ]; }
            }
          }
          if (at && best <= Math.max(0.9, (kp.wireDiameterMm + s.wireDiameterMm) * 0.72)) return at;
          return undefined;
        };
        // The sample's wires lie on the frame wires they are soldered to (the seat middle on the bench, a lead on
        // its wire): those frame wires are fitted with the sticks, and the joint is where they meet. Side by side
        // across the seat (the bench wire ends 12 mm short of the lead wire under the light stick) the nearest
        // corner of one to the other is the joint.
        for (const kp of kpByNum.values()) {
          if (sampleList.includes(kp.number)) continue;
          for (const s of kps) {
            // The seat's / blade's own wires, bent and placed before this step, stay as they are: the stick goes on them.
            if (isPlaced(s.number)) continue;
            const at = reach(kp, s);
            const near = cornerNear(kp.corners, s.corners);
            // Wire-wire touch (within the wires' diameter) or 15 mm apart at their nearest corners: across the seat
            // the bench wire #108 is 2.3 mm from the seat middle #100, and a lead runs on the seat's wire side by side.
            // Side by side across the seat: only the unit's own frame wires (#96 the seat's lead binds to), never a
            // wire of another unit that happens to run through this spot.
            const joint = at ?? (near.d <= 15 && kp.unitId === unitDef.id ? near.at : undefined);
            if (!joint) continue;
            add(joint);
            if (!st.carriedKinetic.includes(kp.number) && !isPlaced(kp.number)) st.carriedKinetic.push(kp.number);
          }
        }
        for (let a = 0; a < kps.length; a++) for (let b = a + 1; b < kps.length; b++) {
          // Both wires on the sample (the leads that make the seat: the middle and the two sides), never two other
          // wires that happen to cross a seat far away from it.
          if (!sampleList.includes(kps[a].number) || !sampleList.includes(kps[b].number)) continue;
          const tol = Math.max(0.9, (kps[a].wireDiameterMm + kps[b].wireDiameterMm) * 0.72);
          for (let i = 0; i < kps[a].corners.length - 1; i++) for (let j = 0; j < kps[b].corners.length - 1; j++) {
            const c = segmentClosest3(kps[a].corners[i][0], kps[a].corners[i][1], kps[a].corners[i][2], kps[a].corners[i + 1][0], kps[a].corners[i + 1][1], kps[a].corners[i + 1][2], kps[b].corners[j][0], kps[b].corners[j][1], kps[b].corners[j][2], kps[b].corners[j + 1][0], kps[b].corners[j + 1][1], kps[b].corners[j + 1][2]);
            // Both wires are soldered where they touch or cross (the dish ribs on the dish wire, the hub ring's
            // wheel spokes): a bent piece threaded through a ring's hole is soldered there too.
            if (c.dist <= tol) add([c.midX, c.midY, c.midZ]);
          }
        }
        st.joints = [...new Map([...st.joints, ...pts].map(j => [j.join(','), j])).values()];
        // The frame wires fitted with the stick: the wires already on the table come before them in the step.
        const fitted = st.carriedKinetic.filter(n => !sampleList.includes(n) && !isPlaced(n));
        st.kineticPieces = [...sampleList, ...fitted, ...st.kineticPieces.filter(n => !fitted.includes(n) && !sampleList.includes(n))];
        st.carriedKinetic = st.carriedKinetic.filter(n => !sampleList.includes(n));
      }
      // The pieces a step places (the panel it raises, its uprights): looked up in the whole sculpture, never in
      // one unit's map alone — the panel's wires belong to the panel's own unit.
      const stepKps = (st: Step): NumberedKineticPiece[] => [...new Set([...st.kineticPieces, ...(st.highlightKineticPieces ?? [])])].map(n => kineticPieces.find(k => k.number === n)).filter((kp): kp is NumberedKineticPiece => Boolean(kp));
      // A ring, collar or eye is named on its own line in the step that places it and gets a joint dot of its own at
      // the place its declared joint (where it is wound on the frame or the shaft) lies on the step's pieces. It
      // is soldered there: to every piece of its step it touches, threads or meets at its joint, and to the pieces
      // already standing it sits on; those pieces are named with it ("#67 … soldered to #66 …"). A ring merged into
      // a raise is soldered where it touches. Flat steps get no dots here (their joints are the flat joints).
      // Every piece soldered to a piece of its own step (the spinner wires to each other, the dish ribs to the dish
      // wire, the eye wound on its frame wire): a joint where the two wires touch, or where a bent piece crosses the
      // ring's hole. A raise step already draws the joints of the uprights it stands and the panel it joins.
      for (const st of [...orderedLoose, ...joinSteps]) {
        if (st.kind === 'raise') continue;
        const here = stepKps(st);
        const addJoint = (j: V3) => { if (!st.joints.some(p => distanceBetween(p, j) < 0.3)) st.joints.push(j); };
        for (let a = 0; a < here.length; a++) for (let b = a + 1; b < here.length; b++) {
          const A = here[a], B = here[b];
          let best = Infinity;
          let at: V3 | undefined;
          for (let i = 0; i < A.corners.length - 1; i++) for (let j = 0; j < B.corners.length - 1; j++) {
            const c = segmentClosest3(A.corners[i][0], A.corners[i][1], A.corners[i][2], A.corners[i + 1][0], A.corners[i + 1][1], A.corners[i + 1][2],
              B.corners[j][0], B.corners[j][1], B.corners[j][2], B.corners[j + 1][0], B.corners[j + 1][1], B.corners[j + 1][2]);
            if (c.dist < best) { best = c.dist; at = [c.midX, c.midY, c.midZ]; }
          }
          const tol = Math.max(0.9, (A.wireDiameterMm + B.wireDiameterMm) * 0.72);
          if (at && best <= tol) { addJoint(at); continue; }
          // A bent wire threaded through a ring's hole (one of its bends lies inside the bore: the deck spokes run
          // out through the hub collar, the roof ribs end on the roof ring) is soldered on the ring's wire where it
          // crosses the hole. A ring or loop that rests in a wire's fork beside the bore, or merely touches a ring's
          // outside, is not threaded through it.
          const bentPiece = (k: NumberedKineticPiece) => k.kind === 'bent' || k.kind === 'curved';
          for (const [ring, other] of [[A, B], [B, A]] as [NumberedKineticPiece, NumberedKineticPiece][]) {
            if (ring.kind !== 'ring' || !ring.ringCenter || ring.ringRadiusMm === undefined || !bentPiece(other)) continue;
            const d = pointToPolylineDistance(ring.ringCenter, other.corners);
            if (d > ring.ringRadiusMm * 0.6) continue;
            addJoint(nearestPointOnPolyline(nearestPointOnPolyline(ring.ringCenter, other.corners), ring.corners));
          }
        }
      }
      for (const st of [...new Set([...orderedLoose, ...joinSteps, ...unitStepsOrdered])]) {
        const own = new Set([...st.kineticPieces, ...(st.highlightKineticPieces ?? [])]);
        const ringSteps = stepKps(st).filter(kp => kp.kind === 'ring' || kp.kind === 'wound-eye');
        if (ringSteps.length === 0) continue;
        const flatStep = stepKps(st).every(kp => Math.abs(kp.corners.reduce((s, c) => s + c[2], 0) / kp.corners.length - tableZ) <= 6);
        const rest = st.kineticPieces.filter(n => !ringSteps.some(r => r.number === n));
        const restLines = kineticShapeLines(rest, kpByNum);
        const ringLines = ringSteps.flatMap(r => kineticShapeLines([r.number], allKpByNum));
        const likeRings = (l: string) => /\beach\b/.test(l) && ringSteps.every(r => new RegExp(`(^|-)${r.number}(-|\\s)`).test(l.slice(1)));
        const moved = ringSteps.some(r => restLines.some(l => new RegExp(`#${r.number}(?![0-9])`).test(l) && !likeRings(l)));
        const raisePanel = st.kind === 'raise' && (st.highlightKineticPieces?.length ?? 0) > 0;
        // A raised piece's joints: every piece of the step it touches or threads (the spinner wires on each other,
        // the eyes wound on the wheel spokes), and a ring's declared joint where it lies on a piece of the step.
        const addRaiseJoint = (j: V3) => { if (!st.joints.some(p => distanceBetween(p, j) < 0.3)) st.joints.push(j); };
        const onStepWire = (j: V3, k: NumberedKineticPiece) => k.number !== undefined && (pointToPolylineDistance(j, k.corners) <= Math.max(0.9, k.wireDiameterMm) || k.joints.some(w => distanceBetween(w, j) <= 0.8));
        const hereAll = stepKps(st);
        for (let a = 0; a < hereAll.length; a++) for (let b = a + 1; b < hereAll.length; b++) {
          const A = hereAll[a], B = hereAll[b];
          let best = Infinity;
          let at: V3 | undefined;
          for (let i = 0; i < A.corners.length - 1; i++) for (let j = 0; j < B.corners.length - 1; j++) {
            const c = segmentClosest3(A.corners[i][0], A.corners[i][1], A.corners[i][2], A.corners[i + 1][0], A.corners[i + 1][1], A.corners[i + 1][2],
              B.corners[j][0], B.corners[j][1], B.corners[j][2], B.corners[j + 1][0], B.corners[j + 1][1], B.corners[j + 1][2]);
            if (c.dist < best) { best = c.dist; at = [c.midX, c.midY, c.midZ]; }
          }
          if (at && best <= Math.max(0.9, (A.wireDiameterMm + B.wireDiameterMm) * 0.72)) addRaiseJoint(at);
        }
        // Every joint a ring of the step makes: a ring's declared joint lies on the ring's own wire; the real joint is
        // where that piece of wire meets the piece it is soldered to (the nearest place on the other wire, within
        // the ring's reach). A slip eye's declared joint is its bore centre: the piece threaded through it (the spoke,
        // the arm) passes through; the a piece it is wound on (the spoke's end) is inside the bore.
        for (const ring of ringSteps) for (const j of ring.joints) {
          const on = hereAll.some(k => k.number !== ring.number && (pointToPolylineDistance(j, k.corners) <= Math.max(0.9, k.wireDiameterMm) || k.joints.some(w => distanceBetween(w, j) <= 0.8)));
          const isEyeOnFrame = ring.kind === 'wound-eye' && hereAll.some(k => k.number !== ring.number && kineticTouches(ring, k)) && false;
          void isEyeOnFrame;
          // A raised ring's declared joint on the pieces it is joined with (the hub collar on the wheel spokes, a
          // ring threaded on a wire): a declared joint that lies on the ring itself is its own centre (not a joint
          // of this step).
          if (ring.kind === 'ring' && hereAll.some(k => k.number !== ring.number && onStepWire(j, k))) addRaiseJoint(j);
          // A slip eye's declared joint is its bore centre: the joint is where the piece it is wound on (a spoke's
          // end, a corner in the bore) meets the eye — the eye's own wire nearest that corner — or the bore centre
          // where a piece passes through it.
          if (ring.kind === 'wound-eye' && j === ring.joints[0]) {
            for (const k of hereAll) {
              if (k.number === ring.number || k.kind === 'ring' || k.kind === 'wound-eye') continue;
              const inBore = k.corners.filter(c => Math.hypot(c[0] - j[0], c[1] - j[1], c[2] - j[2]) <= ring.wireDiameterMm * 2);
              if (inBore.length === 0) continue;
              // Where this piece's own joint (a spoke's end) is the corner in the bore: the eye on that corner.
              const corner = inBore.find(c => k.joints.some(q => distanceBetween(q, c) <= 0.8)) ?? undefined;
              if (corner && pointToPolylineDistance(corner, ring.corners) <= ring.wireDiameterMm * 1.5) addRaiseJoint(nearestPointOnPolyline(corner, ring.corners));
            }
          }
        }
        // A slip eye riding in a raise: its declared joint is its bore centre. The joint is the eye's own declared
        // joint where a wire of the step passes through the bore (the spoke it turns on); else the place on the
        // wire it is wound on nearest the centre (the eye on a spoke's end).
        // A wound eye's soldered place in a raise: the point of its own wire nearest the piece it is wound on's end
        // or joint, within the eye's reach (the slip eyes ride on the seat's own wire).
        for (const eye of ringSteps) if (eye.kind === 'wound-eye') {
          const on = hereAll.find(k => k.number !== eye.number && kineticTouches(eye, k));
          if (!on || st.kind !== 'raise') continue;
          const near = on.joints.map(w => [w, distanceBetween(w, eye.joints[0] ?? eye.corners[0])] as [V3, number]).sort((a, b) => a[1] - b[1])[0];
          if (near && near[1] <= 12) addRaiseJoint(nearestPointOnPolyline(near[0], eye.corners));
        }
        if (moved && !raisePanel) st.pieceLines = [...restLines, ...ringLines];
        else if (!raisePanel && rest.length === 0 && ringSteps.length > 1 && !ringLines.every(l => st.pieceLines.includes(l))) st.pieceLines = ringLines;
        // Flat steps get no dots here (their joints are the flat joints of the panel drawing); the rings keep their
        // own joints there. A flat step holding a ring on a table with its pieces: that ring's joints are drawn on
        // the flat picture (its declared joint) or are missing from the step, so they are worked out here.
        if (flatStep && !ringSteps.some(r => Math.abs(((r as { ringCenter?: V3 }).ringCenter ?? r.corners[0])[2] - tableZ) > 6)) continue;
        const placedBefore = new Set<number>(priorKineticBeforeUnit);
        for (const o of unitStepsOrdered.slice(0, unitStepsOrdered.indexOf(st))) for (const n of [...o.kineticPieces, ...(o.highlightKineticPieces ?? [])]) placedBefore.add(n);
        const earlier = kineticPieces.filter(kp => placedBefore.has(kp.number) && !own.has(kp.number));
        for (const ring of ringSteps) {
          const partners: string[] = [];
          const addJoint = (j: V3) => { if (!st.joints.some(p => distanceBetween(p, j) < 0.3)) st.joints.push(j); };
          const onWire = (j: V3, k: NumberedKineticPiece) => pointToPolylineDistance(j, k.corners) <= Math.max(0.9, k.wireDiameterMm) || k.joints.some(w => distanceBetween(w, j) <= 0.8);
          const anchor = ring.joints.find(j => earlier.some(k => onWire(j, k)));
          const touch = (other: NumberedKineticPiece): V3 | undefined => {
            let best = Infinity;
            let at: V3 | undefined;
            for (let i = 0; i < ring.corners.length - 1; i++) for (let j = 0; j < other.corners.length - 1; j++) {
              const c = segmentClosest3(ring.corners[i][0], ring.corners[i][1], ring.corners[i][2], ring.corners[i + 1][0], ring.corners[i + 1][1], ring.corners[i + 1][2],
                other.corners[j][0], other.corners[j][1], other.corners[j][2], other.corners[j + 1][0], other.corners[j + 1][1], other.corners[j + 1][2]);
              if (c.dist < best) { best = c.dist; at = [c.midX, c.midY, c.midZ]; }
            }
            return at && best <= Math.max(0.9, (ring.wireDiameterMm + other.wireDiameterMm) * 0.72) ? at : undefined;
          };
          const through = (other: NumberedKineticPiece): V3 | undefined => {
            if (!ring.ringCenter || ring.ringRadiusMm === undefined) return undefined;
            if (pointToPolylineDistance(ring.ringCenter, other.corners) > ring.ringRadiusMm) return undefined;
            return nearestPointOnPolyline(nearestPointOnPolyline(ring.ringCenter, other.corners), ring.corners);
          };
          if (anchor) { addJoint(anchor); partners.push(...earlier.filter(k => onWire(anchor, k)).map(k => `#${k.number}`)); }
          for (const other of stepKps(st)) {
            if (other.number === ring.number) continue;
            if (anchor && onWire(anchor, other)) {
              const sit = earlier.some(k => onWire(anchor, k)) && stepKps(st).some(k => k.number !== other.number && k.number !== ring.number && onWire(anchor, k)) ? nearestPointOnPolyline(anchor, other.corners) : anchor;
              addJoint(sit); partners.push(`#${other.number}`); continue;
            }
            // A ring on a piece that stands (a seat's own wire) is soldered where its declared place is nearest
            // that wire's joint or end: the eye's loop around the wire it hangs on.
            const near = anchor ? other.joints.map(w => [w, distanceBetween(w, anchor)] as [V3, number]).sort((a, b) => a[1] - b[1])[0] : undefined;
            // A ring that sits on a piece already standing (the slip-contact eye on its seat's wire: its declared
            // joint is on that wire) is soldered at its own joint, on that piece's wire nearest the joint's place.
            const landing = anchor && earlier.some(k => onWire(anchor, k)) && partners.some(p => earlier.some(k => `#${k.number}` === p))
              ? nearestPointOnPolyline(anchor, other.corners) : undefined;
            // A piece threaded through the ring's hole (a wheel spoke through the hub collar, a slip eye on its
            // spoke's end) is soldered on the ring's wire where it crosses the hole: that beats the nearest-end guess.
            const j = landing ?? through(other) ?? touch(other) ?? (near && near[1] <= 12 ? near[0] : undefined);
            if (j) { addJoint(j); partners.push(`#${other.number}`); }
          }
          const named = [...new Set(partners)];
          if (named.length > 0) {
            const line = kineticShapeLines([ring.number], allKpByNum)[0];
            const suffix = `, soldered to ${named.join(' and ')}`;
            st.pieceLines = st.pieceLines.map(l => l === line ? `${line}${suffix}` : l);
            if (st.pieceLines.length === 0 || !st.pieceLines.includes(`${line}${suffix}`)) st.pieceLines = [...st.pieceLines, `${line}${suffix}`];
          }
        }
      }
      // The seat / blade built in the bench close-up is placed there: the step that bent its wires flat does not
      // take it again (the other seven seats / blades are hung after it).
      const mountedPieces = new Set(mountedSteps.flatMap(st => st.mountedSample?.pieces ?? []));
      for (const st of unitStepsOrdered) {
        if (st.mountedSample) continue;
        if (st.kineticPieces.some(n => mountedPieces.has(n))) {
          st.kineticPieces = st.kineticPieces.filter(n => !mountedPieces.has(n));
          st.pieceLines = kineticShapeLines(st.kineticPieces, kpByNum);
        }
      }
      // Prior sets follow the new order, so each drawing shows exactly what is already on the table.
      // A mounted step draws its seat / blade close up (highlighted, not yet placed), never as prior wires.
      {
        const priorK = [...priorKineticBeforeUnit];
        const priorP = [...priorPartsBeforeUnit];
        for (const st of unitStepsOrdered) {
          const sampleSet = new Set(st.mountedSample?.pieces ?? []);
          st.priorKineticPieces = priorK.filter(n => !sampleSet.has(n) && !(st.carriedKinetic ?? []).includes(n));
          st.priorParts = [...priorP];
          priorK.push(...st.kineticPieces);
          priorP.push(...st.newParts);
        }
      }

      units.push({
        id: unitDef.id,
        name: sectionHead(unitDef.id, usedHeads),
        matLabels: [] as string[],
        circuitPieces: [],
        kineticPieces: unitKPieces.map(kp => kp.number),
        partition,
        steps: unitStepsOrdered,
      });
    };

    // The motor wrap (the mount) is placed before the bearings and the crank: nothing on the shaft comes first.
    const motorUnit = kg.unitOrder.find(u => u.stage === 'motor');
    const bearingAt = kg.unitOrder.findIndex(u => u.stage === 'bearing');
    const unitsToBuild = [...kg.unitOrder];
    if (motorUnit && bearingAt >= 0 && unitsToBuild.indexOf(motorUnit) > bearingAt) {
      unitsToBuild.splice(unitsToBuild.indexOf(motorUnit), 1);
      unitsToBuild.splice(bearingAt, 0, motorUnit);
    }
    for (const unitDef of unitsToBuild) {
      const unitKPieces = kineticPieces.filter(kp => kp.unitId === unitDef.id);
      if (unitKPieces.length === 0 && unitDef.stage !== 'bearing' && unitDef.stage !== 'motor') continue;
      addMechanicalUnit(unitDef, unitKPieces);
    }

    const strayK = kineticPieces.filter(kp => !placedKineticPieces.includes(kp.number));
    if (strayK.length > 0) {
      addMechanicalUnit({ id: 'extra-kinetic', name: 'Remaining wires', stage: 'frame' }, strayK);
    }

    const unplacedMotors = motorParts.filter(id => !placedParts.includes(id));

    const finalUnitId = 'drive';
    const finalUnitName = '';
    const finalSteps: Step[] = [];
    const drive = built.kinetic!.drive;
    // The flexible leads of the sculpture (the sleeved motor leads up the tower leg, the servo cable): one step
    // naming each lead, its length and both ends, drawn in its own colour.
    const leadLines = softLeadLines(spec, built, parts, kg.softWires, kg.pieces);
    if (leadLines.length > 0 && drive.driveMechanism === 'direct-gearbox') {
      const upTheLeg = kg.softWires.some(sw => /up the .*leg/i.test(sw.description));
      const bridle = kg.softWires.some(sw => /bridle/i.test(sw.description));
      pushStep(finalSteps, {
        kind: 'bands',
        unitId: finalUnitId,
        unitName: finalUnitName,
        title: upTheLeg ? 'Wire the motor' : bridle ? 'Fit the horsehead bridle' : 'Wire the flexible leads',
        note: upTheLeg
          ? 'Cut each lead to length, tie it up the right tower leg. Red: pin 1 to tab A. Black: pin 2 to tab B.'
          : bridle
            ? 'Bend the soft bridle so it leaves the horsehead arc and lands on the rod without pulling. Solder both ends.'
            : 'Cut each lead to its length and solder both ends where its line says.',
        holdingAid: 'none',
        pieceLines: leadLines,
        partLines: [],
        pieces: [],
        kineticPieces: [],
        newParts: [],
        newLegs: [],
        joints: [],
      });
    }
    if (drive.driveMechanism === 'direct-gearbox') {
      const boardIds = spec.parts.filter(p => /speed board/i.test(plainPartName(spec, p.id, parts))).map(p => p.id);
      pushStep(finalSteps, {
        kind: 'bands',
        unitId: finalUnitId,
        unitName: finalUnitName,
        title: 'Check the speed board labels',
        note: 'Match Power+ and Power- to the labels printed under your 1803BK board. Motor tab A and motor tab B have no polarity; swap to reverse.',
        holdingAid: 'none',
        pieceLines: [],
        partLines: boardIds.map(id => partLine(id, spec, parts)),
        pieces: [],
        kineticPieces: [],
        newParts: unplacedMotors,
        highlightParts: boardIds,
        newLegs: [],
        joints: [],
        arrows: kg.arrows,
      });
    } else {
      pushStep(finalSteps, {
        kind: 'bands',
        unitId: finalUnitId,
        unitName: finalUnitName,
        title: 'Solder the soft hinge lead',
        note: 'Leave slack in the hinge wire so it never pulls the arm. Tip the arm by hand: closed must touch, open must clear 3 mm.',
        holdingAid: 'none',
        pieceLines: leadLines.length > 0 ? leadLines : kg.softWires.map(sw => sw.description),
        partLines: [],
        pieces: [],
        kineticPieces: [],
        newParts: unplacedMotors,
        newLegs: [],
        joints: [],
        arrows: kg.arrows,
      });
    }

    const ballastLabel = `${drive.ballastResistanceOhms} ohm ${drive.ballastRatedWatts} W`;
    const minDutyPct = Math.round(drive.minPwmDuty * 100);
    const cleanedFirstRun = kg.firstRunSteps.map(s => plainGuideWording(s));
    const startLine = drive.driveMechanism === 'direct-gearbox'
      ? `Turn the knob past ${minDutyPct}% to start.`
      : 'Watch the slow sweep of the arm.';
    const hotLine = '';
    const powerNote = hasTabbed18650
      ? `Fit the ${fastFuse}, check no short, then switch on. ${startLine} ${hotLine}`.trim()
      : hasBatteryPower
        ? `Fit the ${fastFuse} and the cell, then switch on. ${startLine} ${hotLine}`.trim()
        : `Fit the ${fastFuse}, then plug in 5 V. ${startLine} ${hotLine}`.trim();
    pushStep(finalSteps, {
      kind: 'power',
      unitId: finalUnitId,
      unitName: finalUnitName,
      title: 'Run it at the lowest speed',
      note: `${powerNote} ${hotLine}`,
      holdingAid: 'none',
      pieceLines: [],
      partLines: [],
      pieces: [],
      kineticPieces: [],
      newParts: [],
      newLegs: [],
      joints: [],
      arrows: kg.arrows,
    });

    units.push({
      id: finalUnitId,
      name: finalUnitName,
      matLabels: [],
      circuitPieces: [],
      kineticPieces: [],
      partition: partitionUnitIntoPanels([], finalUnitId),
      steps: finalSteps,
    });
  }

  if (isMoving) {
    const kpAll = new Map(kineticPieces.map(k => [k.number, k]));
    // A bearing step's plain rings (the roof ring, the finial loop) move into the step that fits the piece they
    // touch too (the roof ribs end on the roof ring; the finial loop rests in the spire posts' forks): the step
    // fits the ring with its own wires, named on its own line, with its joint drawn there. Wound eyes stay in
    // their winding step (the bit is in its note).
    for (const st of units.flatMap(u => u.steps)) {
      if (st.kind !== 'bearing' || st.kineticPieces.length !== 1) continue;
      const kp = kpAll.get(st.kineticPieces[0]);
      if (!kp || kp.kind !== 'ring' || kp.mandrelDiaMm !== undefined) continue;
      const unit = units.find(u => u.steps.includes(st));
      if (!unit) continue;
      // The step that fits the piece it rests on: the first step (in printed order) holding a wire it touches.
      const host = units.flatMap(u => u.steps).find(o => o.unitId !== 'bearings' && o !== st && o.kind !== 'bearing' && !o.mountedSample
        && o.kineticPieces.some(n => { const k = kpAll.get(n); return Boolean(k && k.unitId !== 'bearings' && k.kind !== 'ring' && kineticTouches(kp, k)); }));
      if (!host) continue;
      unit.steps = unit.steps.filter(o => o !== st);
      unit.kineticPieces = unit.kineticPieces.filter(n => n !== kp.number);
      if (unit.steps.length === 0) units.splice(units.indexOf(unit), 1);
      steps.splice(steps.indexOf(st), 1);
      host.kineticPieces = [...host.kineticPieces, kp.number];
      const line = kineticShapeLines([kp.number], kpAll)[0];
      if (line) host.pieceLines = [...host.pieceLines, line];
      const hostUnit = units.find(u => u.steps.includes(host));
      if (hostUnit && !hostUnit.kineticPieces.includes(kp.number)) hostUnit.kineticPieces = [...hostUnit.kineticPieces, kp.number];
      // Its joint: its declared joint where it lies on a piece of its new step, else the place on that piece's wire
      // nearest that joint (the finial loop seated in the forks of the spire posts).
      for (const j of kp.joints) {
        for (const n of host.kineticPieces) {
          const w = kpAll.get(n);
          if (!w || w.number === kp.number || w.kind === 'ring' || w.kind === 'wound-eye' || !kineticTouches(kp, w)) continue;
          const on = pointToPolylineDistance(j, w.corners) <= Math.max(0.9, w.wireDiameterMm) || w.joints.some(q => distanceBetween(q, j) <= 0.8);
          const at = on ? j : nearestPointOnPolyline(j, w.corners);
          if (!host.joints.some(p => distanceBetween(p, at) < 0.3)) host.joints.push(at);
        }
      }
    }
    ringsBeforeLanders(units, kineticPieces);
    attachEyes(units, kineticPieces);
    stationaryBearingsFirst(units, kineticPieces);
    ringJoints(units, kineticPieces, tableZ);
    pruneOrphanJoints(units, kineticPieces, allPieces, tableZ);
    refitAlikeNotes(units, kineticPieces);
    windBeforeFitting(units);
    resetPriors(units);
  }

  // A unit's piece table (the first card of its chapter) lists the pieces its steps use: a piece fitted, raised or
  // shown in a step is listed by that step's unit, so its table comes before the first step that uses it. A piece
  // another unit's earlier step already placed and listed stays in that unit's table only (a bearing step naming
  // again the eye it winds does not list the eye a second time).
  const listed = new Set<number>();
  for (const unit of units) {
    const used = new Set<number>();
    for (const st of unit.steps) for (const n of [...st.kineticPieces, ...(st.highlightKineticPieces ?? [])]) if (!listed.has(n)) used.add(n);
    for (const n of used) listed.add(n);
    unit.kineticPieces = [...used].sort((a, b) => a - b);
  }

  const flatJointCount = units.reduce((s, u) => s + u.partition.flatJointCount, 0);
  const totalJointCount = units.reduce((s, u) => s + u.partition.totalJointCount, 0);

  return {
    pieces: allPieces,
    kineticPieces,
    legConnections: allLegs,
    directJoins: allDirectJoins,
    units,
    // The printed order is the units' own step order (merged and re-ordered inside a unit).
    steps: units.flatMap(u => u.steps),
    flatJointCount,
    totalJointCount,
  };
}

/**
 * A ring, hub or collar comes before the straight and bent pieces that land on it (or in the same step, or in the
 * same flat panel). A ring that only meets pieces placed later has nothing to stand on in an earlier step, so it
 * joins the step of the first piece that touches it.
 */
function ringsBeforeLanders(units: GuideUnit[], kineticPieces: NumberedKineticPiece[]): void {
  const kpByNum = new Map(kineticPieces.map(kp => [kp.number, kp]));
  const isRing = (kp: NumberedKineticPiece) => kp.kind === 'ring' || kp.kind === 'wound-eye';
  const isLander = (kp: NumberedKineticPiece) => kp.kind === 'straight' || kp.kind === 'bent' || kp.kind === 'curved';
  for (let guard = 0; guard < 1000; guard++) {
    const steps = units.flatMap(u => u.steps);
    const panelKey = new Map<number, string>();
    steps.forEach((st, i) => {
      if (st.kind === 'panel') for (const n of st.kineticPieces) panelKey.set(n, `${i}:${st.panel?.id ?? ''}`);
    });
    const index = new Map<Step, number>(steps.map((st, i) => [st, i]));
    let moved = false;
    for (const ring of kineticPieces) {
      if (!isRing(ring)) continue;
      const own = steps.find(st => st.kineticPieces.includes(ring.number));
      if (!own) continue;
      let target: Step | undefined;
      let targetAt = index.get(own)!;
      for (const st of steps) {
        const at = index.get(st)!;
        if (at >= targetAt) continue;
        for (const n of st.kineticPieces) {
          const piece = kpByNum.get(n);
          if (!piece || !isLander(piece)) continue;
          if (panelKey.get(n) !== undefined && panelKey.get(n) === panelKey.get(ring.number)) continue;
          if (!kineticTouches(ring, piece)) continue;
          target = st;
          targetAt = at;
          break;
        }
      }
      if (!target) continue;
      own.kineticPieces = own.kineticPieces.filter(n => n !== ring.number);
      // A bearing step that winds the ring keeps naming it: highlighted in its picture, on its piece line.
      if (own.kind === 'bearing') own.highlightKineticPieces = [...(own.highlightKineticPieces ?? []), ring.number];
      // A raise step named after the ring it no longer adds is named again by what it still adds ("Add the front
      // leg", not the slider guide ring that moved into the panel step).
      if (own.kind === 'raise' && own.kineticPieces.length > 0) {
        const subject = chunkSummary(own.kineticPieces, kpByNum, own.unitName).title;
        own.kineticSubject = subject;
        own.title = `Add the ${subject}`;
      }
      target.kineticPieces = [...target.kineticPieces, ring.number].sort((a, b) => a - b);
      const lines = (st: Step) => kineticShapeLines([...st.kineticPieces, ...(st.highlightKineticPieces ?? [])], kpByNum);
      own.pieceLines = lines(own);
      target.pieceLines = lines(target);
      if (!own.kineticPieces.length && own.kind !== 'panel') {
        // A bearing step keeps its note: the builder still reads how the bearing is made (on which bit or dowel),
        // and the note is said once. Any other emptied step goes, its winding instruction travelling with the ring
        // into the step that now makes it.
        if (own.kind === 'bearing' && own.note) {
          // stays
        } else {
          carryWindingNote(target, own);
          const unit = units.find(u => u.steps.includes(own));
          if (unit) unit.steps = unit.steps.filter(st => st !== own);
        }
      }
      moved = true;
      break;
    }
    if (!moved) break;
  }
}

/**
 * A step's joint dots are the joints where its own pieces are soldered (its kinetic pieces, its static wires).
 * When pieces are regrouped after a raise is built (a ring moves to the step of what it turns on, a leg stands in
 * another step), the joint a piece made with a piece that is no longer in the step is not this step's joint: it
 * goes. Flat panel steps (their flat joints are the panel's own) are left alone.
 */
function pruneOrphanJoints(units: GuideUnit[], kineticPieces: NumberedKineticPiece[], allPieces: readonly Piece[], tableZ: number): void {
  const kpByNum = new Map(kineticPieces.map(kp => [kp.number, kp]));
  const pieceByNum = new Map(allPieces.map(p => [p.number, p]));
  for (const st of units.flatMap(u => u.steps)) {
    if (st.kind === 'panel' || st.kind === 'bearing' || st.joints.length === 0) continue;
    const here = [...new Set([...st.kineticPieces, ...(st.highlightKineticPieces ?? [])])].map(n => kpByNum.get(n)).filter((kp): kp is NumberedKineticPiece => Boolean(kp));
    if (here.length > 0 && here.every(kp => Math.abs(kp.corners.reduce((a, c) => a + c[2], 0) / kp.corners.length - tableZ) <= 6)) continue;
    const wires = [...here.map(kp => ({ corners: kp.corners, r: kp.wireDiameterMm / 2 })), ...(st.pieces ?? []).map(n => pieceByNum.get(n)).filter((p): p is Piece => Boolean(p)).map(p => ({ corners: p.corners, r: 0.5 }))];
    if (wires.length === 0) continue;
    st.joints = st.joints.filter(j => wires.some(w => pointToPolylineDistance(j, w.corners) <= Math.max(0.9, w.r + 0.5) || here.some(kp => kp.joints.some(wj => distanceBetween(wj, j) <= 1.0))));
  }
}

/**
 * A ring that has come to sit in a step (a collar on the hub the spokes run through, a deck ring the spokes end
 * on) is soldered where it meets the step's pieces: the joint is on the ring's wire where a bent piece passes
 * through its hole, or where it touches a piece; a ring whose declared joint lies on a piece of the step (an eye
 * around its spoke's end, a collar round the shaft it sits on) keeps that joint. Runs after every step move, so a
 * ring moved into a later step gets the joint there. Only the steps that hold a ring are touched.
 */
function ringJoints(units: GuideUnit[], kineticPieces: NumberedKineticPiece[], tableZ: number): void {
  const kpByNum = new Map(kineticPieces.map(kp => [kp.number, kp]));
  for (const st of units.flatMap(u => u.steps)) {
    const here = [...new Set([...st.kineticPieces, ...(st.highlightKineticPieces ?? [])])].map(n => kpByNum.get(n)).filter((kp): kp is NumberedKineticPiece => Boolean(kp));
    const rings = here.filter(kp => kp.kind === 'ring' || kp.kind === 'wound-eye');
    if (rings.length === 0) continue;
    if (here.every(kp => Math.abs(kp.corners.reduce((a, c) => a + c[2], 0) / kp.corners.length - tableZ) <= 6)) continue;
    const addJoint = (j: V3) => { if (!st.joints.some(p => distanceBetween(p, j) < 0.3)) st.joints.push(j); };
    const onWire = (j: V3, k: NumberedKineticPiece) => k.number !== undefined && (pointToPolylineDistance(j, k.corners) <= Math.max(0.9, k.wireDiameterMm) || k.joints.some(w => distanceBetween(w, j) <= 0.8));
    for (const ring of rings) {
      if (st.joints.some(j => onWire(j, ring).valueOf() && ring.kind === 'ring' && false)) continue;
      // Its declared joint already drawn in the step.
      if (ring.joints.some(j => st.joints.some(p => distanceBetween(p, j) < 0.3))) continue;
      const parts = here.filter(k => k.number !== ring.number && k.kind !== 'ring' && k.kind !== 'wound-eye');
      let joint: V3 | undefined;
      for (const j of ring.joints) if (parts.some(k => onWire(j, k))) { joint = j; break; }
      if (!joint && ring.ringCenter && ring.ringRadiusMm !== undefined) {
        const bent = parts.filter(k => k.kind === 'bent' || k.kind === 'curved');
        const through = bent.find(k => pointToPolylineDistance(ring.ringCenter!, k.corners) <= ring.ringRadiusMm! * 0.6);
        if (through) joint = nearestPointOnPolyline(nearestPointOnPolyline(ring.ringCenter, through.corners), ring.corners);
      }
      if (!joint) {
        let best = Infinity;
        for (const other of parts) for (let i = 0; i < ring.corners.length - 1; i++) for (let j = 0; j < other.corners.length - 1; j++) {
          const c = segmentClosest3(ring.corners[i][0], ring.corners[i][1], ring.corners[i][2], ring.corners[i + 1][0], ring.corners[i + 1][1], ring.corners[i + 1][2],
            other.corners[j][0], other.corners[j][1], other.corners[j][2], other.corners[j + 1][0], other.corners[j + 1][1], other.corners[j + 1][2]);
          if (c.dist < best) { best = c.dist; joint = [c.midX, c.midY, c.midZ]; }
        }
        if (best > Math.max(0.9, ring.wireDiameterMm * 1.44)) joint = undefined;
      }
      if (joint) addJoint(joint);
    }
  }
}

/**
 * A stationary bearing ring goes in before anything that turns in or on it (the deck ring, the hub collar, the
 * thrust race, the spire posts). Its step moves in front of the first step that holds a piece reaching its bore,
 * in the order the pieces of its unit are placed; its winding note and links travel with it.
 */
function stationaryBearingsFirst(units: GuideUnit[], kineticPieces: NumberedKineticPiece[]): void {
  const kpByNum = new Map(kineticPieces.map(kp => [kp.number, kp]));
  for (const ring of kineticPieces) {
    if (ring.kind !== 'ring' || !/stationary/i.test(ring.name) || !ring.ringCenter || ring.ringRadiusMm === undefined) continue;
    // The ring's own unit: the step that places it.
    const unit = units.find(u => u.steps.some(st => st.kineticPieces.includes(ring.number)));
    if (!unit) continue;
    const ringAt = unit.steps.findIndex(st => st.kineticPieces.includes(ring.number));
    // What turns in or on the bearing: its centre line reaches the ring's radius from the ring centre.
    const turns = (kp: NumberedKineticPiece) => kp.number !== ring.number && kp.corners.length > 1 &&
      pointToPolylineDistance(ring.ringCenter!, kp.corners) <= ring.ringRadiusMm! + kp.wireDiameterMm;
    // The bearing goes in before the first turning piece: its own step moves in front of the step that
    // first places one (step order). A panel step is soldered flat on paper and already holds the ring's shape.
    const first = units.flatMap(u => u.steps).find(st => st.kind !== 'panel' && st.kineticPieces.some(n => { const kp = kpByNum.get(n); return kp ? turns(kp) : false; }));
    if (!first) continue;
    const order = units.flatMap(u => u.steps);
    if (order.indexOf(first) >= order.indexOf(unit.steps[ringAt])) continue;
    const own = unit.steps[ringAt];
    unit.steps = unit.steps.filter(st => st !== own);
    const hostUnit = units.find(u => u.steps.includes(first)) ?? unit;
    hostUnit.steps.splice(hostUnit.steps.indexOf(first), 0, own);
  }
}

/** One seat / blade close up: that one body's wire pieces, its light stick and its resistor, each end to its piece. */
function mountedSampleOf(
  items: { id: string; type: string; label: string; pos: V3; rot: V3; plus?: V3; ground?: V3; bodyId: string; name: string }[],
  kineticPieces: NumberedKineticPiece[],
  parts: Parts,
): MountedSample | undefined {
  const stick = items.find(it => it.type.startsWith('led-filament-'));
  if (!stick || !stick.plus || !stick.ground) return undefined;
  // The seat is the family of bodies named after the stick's body ("seat-1-plus", "seat-1-ground", "seat-1-mid");
  // a blade has no family name: the stick's own frame wire (the one its plus end is soldered to), the lead its other
  // end is soldered to and the wires named after that blade ("blade-1-…") are taken instead. A close-up holds one
  // kind of piece: the rings a seat or blade hangs on (slip eyes, hub, mast), the curved blade outline, the hub mast
  // and the other blades' spars are the wheel's, not the seat's. The stick's end lands on the nearest wire within
  // 12 mm, or within the gap a wire runs to a part (25 mm): the airframe takes the blade's far end.
  const family = stick.bodyId.replace(/-[^-]+$/, '');
  const familyPieces = kineticPieces.filter(kp => kp.sourceId.startsWith(family));
  const bladeName = stick.id.replace(/^blade_led_?/, 'blade-').replace(/^seat_led_?/, 'seat-');
  const nearestPiece = (p: V3, list: NumberedKineticPiece[], maxMm = 12): NumberedKineticPiece | undefined => {
    let best: NumberedKineticPiece | undefined;
    let bestD = Infinity;
    for (const kp of list) {
      const d = pointToPolylineDistance(p, kp.corners);
      if (d < bestD) { bestD = d; best = kp; }
    }
    return best && bestD <= maxMm ? best : undefined;
  };
  const whole = (kp: NumberedKineticPiece) => kp.kind === 'straight' || kp.kind === 'bent';
  const nearPieces = kineticPieces.filter(kp => pointToPolylineDistance(stick.pos, kp.corners) <= 20);
  const ownFamily = familyPieces.filter(whole);
  // One seat: at most 12 wires (a seat has 12 or 13, a blade 4).
  const seatPieces = ownFamily.length > 12 ? ownFamily.slice(0, 12) : ownFamily;
  const bladePieces = [
    nearestPiece(stick.plus, kineticPieces.filter(whole)),
    nearestPiece(stick.ground, kineticPieces.filter(whole), 25),
    ...nearPieces.filter(kp => whole(kp) && (kp.sourceId.startsWith(`${bladeName}-`) || kp.sourceId.includes(`-${bladeName}-`)) && kp.unitId !== 'bearings'),
  ].filter((kp): kp is NumberedKineticPiece => Boolean(kp));
  const samplePieces = seatPieces.length >= 8 ? seatPieces : bladePieces.length > 0 ? [...new Map(bladePieces.map(kp => [kp.number, kp])).values()] : nearPieces.filter(whole);
  const nearest = (p: V3): number | undefined => {
    let best: NumberedKineticPiece | undefined;
    let bestD = Infinity;
    for (const kp of samplePieces) {
      const d = pointToPolylineDistance(p, kp.corners);
      if (d < bestD) { bestD = d; best = kp; }
    }
    return best && bestD <= 12 ? best.number : undefined;
  };
  const resistor = items
    .filter(it => isResistorPart({ type: it.type }))
    .sort((a, b) => distanceBetween(a.pos, stick.pos) - distanceBetween(b.pos, stick.pos))[0];
  const sampleItems: MountedSampleItem[] = [
    {
      id: stick.id, type: stick.type, label: stick.label, name: stick.name, pos: stick.pos, rot: stick.rot,
      ends: [
        { at: stick.plus, piece: nearest(stick.plus), plus: true },
        { at: stick.ground, piece: nearest(stick.ground), plus: false },
      ],
    },
  ];
  if (resistor) {
    // The resistor's two leads: its part pins (pin 1 is the plus side, pin 2 the ground side) turned into place.
    // Each lead is soldered to the frame wire it meets, as the part line says ("leads to #96 and #88").
    const pins = parts[resistor.type]?.pins ?? [['1', [-5.08, 0, 0]], ['2', [5.08, 0, 0]]];
    const ends: MountedSampleEnd[] = pins.map(([pin, local]) => {
      const w = rotPt(resistor.rot, local);
      const at: V3 = [resistor.pos[0] + w[0], resistor.pos[1] + w[1], resistor.pos[2] + w[2]];
      let best: NumberedKineticPiece | undefined;
      let bestD = Infinity;
      for (const kp of nearPieces) {
        const d = pointToPolylineDistance(at, kp.corners);
        if (d < bestD) { bestD = d; best = kp; }
      }
      return { at, piece: best && bestD <= 14 ? best.number : undefined, plus: pin === pins[0][0] };
    });
    sampleItems.push({ id: resistor.id, type: resistor.type, label: resistor.label, name: resistor.name, pos: resistor.pos, rot: resistor.rot, ends });
  }
  return { pieces: samplePieces.map(kp => kp.number), items: sampleItems, same: items.filter(it => it.type.startsWith('led-filament-')).length };
}

/** "Bend N alike" counts the pieces the step lists; a step of several lengths or shapes says what it holds, per shape. */
/**
 * A slip eye wound on a moving wire (a wheel spoke, a seat's own wire, a crank arm) is soldered to that wire: the
 * bearing step that winds it (a wound eye on its drill bit) keeps its winding note, and the eye itself is fitted
 * with the wire it is wound on, in the step that places that wire. It is named on its own line there, soldered to
 * the wire, with a joint dot at its bore's place on the wire (the declared joint for an eye the wire passes
 * through, the wire's end corner in the bore for an eye on a wire's end).
 */
const at2 = (j: V3, corners: readonly V3[], inBore: V3 | undefined, w: NumberedKineticPiece, declared: boolean): V3 => {
  if (declared) return j;
  if (inBore) return inBore;
  return nearestPointOnPolyline(j, corners);
};
/** An eye is wound before it is soldered on: a winding step whose eyes are fitted by other steps goes right before
 *  the first of those steps. */
function windBeforeFitting(units: GuideUnit[]): void {
  for (const winding of units.flatMap(u => u.steps).filter(st => st.kind === 'bearing' && st.kineticPieces.length === 0)) {
    const wound = winding.highlightKineticPieces ?? [];
    const from = units.find(u => u.steps.includes(winding))!;
    const to = units.find(u => u.steps.some(st => st.kineticPieces.some(n => wound.includes(n))));
    if (!to) continue;
    from.steps = from.steps.filter(st => st !== winding);
    const at = to.steps.findIndex(st => st.kineticPieces.some(n => wound.includes(n)));
    to.steps = [...to.steps.slice(0, at), winding, ...to.steps.slice(at)];
  }
}

function attachEyes(units: GuideUnit[], kineticPieces: NumberedKineticPiece[]): void {
  const kpByNum = new Map(kineticPieces.map(kp => [kp.number, kp]));
  const stepsNow = units.flatMap(u => u.steps);
  for (const eye of kineticPieces) {
    if (eye.kind !== 'wound-eye' || eye.mandrelDiaMm === undefined) continue;
    // An eye the lander rule already placed in a step of its own (a ring panel's spoke, a spoke end) stays there.
    const home = stepsNow.find(st => st.kineticPieces.includes(eye.number));
    if (home && home.unitId !== 'bearings') continue;
    // The step that places the wire the eye is wound on: the first step (printed order) of another unit holding a
    // wire the eye touches, not its own bearing step.
    const steps = units.flatMap(u => u.steps);
    const host = steps.find(st => st.unitId !== 'bearings' && st.unitId !== 'circuit-unit' && st.kind !== 'bearing' && st.kind !== 'panel' && !st.mountedSample
      && st.kineticPieces.some(n => { const k = kpByNum.get(n); return Boolean(k && k.unitId !== 'bearings' && k.kind !== 'ring' && k.kind !== 'wound-eye' && kineticTouches(eye, k)); }));
    if (!host) continue;
    if (host.kineticPieces.includes(eye.number)) continue;
    const wire = host.kineticPieces.map(n => kpByNum.get(n)).filter((k): k is NumberedKineticPiece => Boolean(k && k.kind !== 'ring' && k.kind !== 'wound-eye' && kineticTouches(eye, k)));
    // The wire it is wound on: the wire it touches at its bore (its declared joint, or the wire's end).
    const j = eye.joints[0] ?? eye.corners[0];
    const woundOn = wire.find(k => pointToPolylineDistance(j, k.corners) <= Math.max(0.9, k.wireDiameterMm) * 1.5) ?? wire[0];
    if (!woundOn) continue;
    // It leaves its winding step (the step stays: it carries the drill-bit note).
    const own = steps.find(st => st.unitId === 'bearings' && st.kind === 'bearing' && st.kineticPieces.includes(eye.number));
    if (own) {
      own.kineticPieces = own.kineticPieces.filter(n => n !== eye.number);
      own.highlightKineticPieces = [...(own.highlightKineticPieces ?? []), eye.number];
      own.pieceLines = kineticShapeLines([...own.kineticPieces, ...own.highlightKineticPieces], kpByNum);
    }
    const unitOfOwn = units.find(u => u.steps.includes(own!));
    if (unitOfOwn) unitOfOwn.kineticPieces = unitOfOwn.kineticPieces.filter(n => n !== eye.number);
    host.kineticPieces = [...host.kineticPieces, eye.number];
    const line = kineticShapeLines([eye.number], kpByNum)[0];
    // Where on the wire: the point of the wire the eye's bore centre sits on (within the bore), else the wire's
    // end corner inside the bore, else the wire's nearest point to the centre.
    const corners = woundOn.corners;
    const inBore = corners.find(c => c !== corners[0] && c !== corners[corners.length - 1] && woundOn.joints.some(q => distanceBetween(q, c) <= 0.8)
      && Math.hypot(c[0] - j[0], c[1] - j[1], c[2] - j[2]) <= eye.wireDiameterMm * 3);
    // The joint dot: the eye's declared joint (its first corner) where a wire of its step passes through its
    // bore centre (the spoke it turns on: within the eye's ring radius), else the point on the wire it is wound
    // on nearest that centre.
    // For an eye whose bore centre is its declared joint the dot is that centre.
    const centre = (eye as NumberedKineticPiece & { ringCenter?: V3 }).ringCenter ?? j;
    const throughCentre = wire.some(k => k.number !== eye.number && pointToPolylineDistance(centre, k.corners) <= Math.max(0.9, eye.ringRadiusMm ?? 0));
    const at = throughCentre && distanceBetween(centre, j) <= 1.0 ? j : at2(j, corners, inBore, woundOn, false);
    if (line) host.pieceLines = [...host.pieceLines.filter(l => l !== line), `${line}, soldered to #${woundOn.number}`];
    if (!host.joints.some(p => distanceBetween(p, at) < 0.3)) host.joints.push(at);
    const hostUnit = units.find(u => u.steps.includes(host));
    if (hostUnit && !hostUnit.kineticPieces.includes(eye.number)) hostUnit.kineticPieces = [...hostUnit.kineticPieces, eye.number];
  }
  // A winding step emptied of its pieces goes (its note is not printed alone).
  for (const u of units) if (u.id === 'bearings') {
    const gone = u.steps.filter(st => st.kind === 'bearing' && st.kineticPieces.length === 0 && !st.note);
    u.steps = u.steps.filter(st => !gone.includes(st));
  }
}

function refitAlikeNotes(units: GuideUnit[], kineticPieces: NumberedKineticPiece[]): void {
  const kpByNum = new Map(kineticPieces.map(kp => [kp.number, kp]));
  const usedNotes = new Set<string>();
  const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
  for (const step of units.flatMap(u => u.steps)) {
    const said = /^Bend (\w+)([^.]*?) and check (?:them|each piece) in your hand\./.exec(step.note);
    if (!said) continue;
    const pieces = step.kineticPieces.map(n => kpByNum.get(n)).filter((kp): kp is NumberedKineticPiece => Boolean(kp));
    if (pieces.length === 0) continue;
    const count = pieces.length;
    const ownName = (kp: NumberedKineticPiece) => plainKineticTitle(plainShapeName(kp.name));
    // What one piece is called in the note: its plain name, "brass ring" for a ring, else an unnamed wire: by its
    // length when the step holds more than one shape ("eight wires (12 mm)"), or "wire".
    // Shape keys are the piece lines' own: equal keys print on one line ("#43-44  66 mm each, 2 tail boom longerons").
    const oneShape = new Set(pieces.map(kp => kp.shapeKey)).size === 1;
    const nameOf = (kp: NumberedKineticPiece) => ownName(kp) || (/ring/i.test(kp.name) ? 'brass ring' : oneShape ? 'wire' : `wire (${Math.round(kp.cutLengthMm)} mm)`);
    // Piece lines are in piece-number order: the note names the shapes in that order.
    const order: string[] = [];
    for (const kp of [...pieces].sort((a, b) => a.number - b.number)) if (!order.includes(nameOf(kp))) order.push(nameOf(kp));
    const countWord = (n: number) => (n === 1 ? 'one' : n < 20 ? numberWord(n) : String(n));
    const bendLine = (names: string[]) => `Bend ${listWords(names.map(name => {
      const n = pieces.filter(kp => nameOf(kp) === name).length;
      const sized = /^wire \((\d+) mm\)$/.exec(name);
      if (sized) return `${countWord(n)} wire${n === 1 ? '' : 's'} (${sized[1]} mm)`;
      return `${countWord(n)} ${n === 1 ? singularPhrase(name) : pluralPhrase(name, n)}`;
    }))}, and check each piece in your hand.`;
    const tail = step.note.slice(said[0].length);
    const sameLength = pieces.every(kp => Math.abs(kp.cutLengthMm - pieces[0].cutLengthMm) < 0.05);
    const word = count < 20 ? numberWord(count) : String(count);
    // One shape: "Bend four alike" (unnamed wires) or "Bend the tail boom longerons" (named pieces; the lines give
    // each one's size). Several shapes: one line per shape in the lines' order.
    let next = order.length === 1
      ? (sameLength && /^wire/.test(order[0]) ? `Bend ${word} alike and check them in your hand.` : `Bend the ${pluralPhrase(order[0], count)}.`)
      : bendLine(order);
    // More shapes than the 25 words of prose allow ("Bend two wires (139 mm), two wires (61 mm), ..."): say how
    // many pieces the step bends; the lines list each shape.
    if (order.length > 1 && words(next) + words(tail) > 25) {
      // Next best: the shapes in short form ("2 wire 139 mm, 2 wire 61 mm, 1 brass ring").
      // Short form: the count first, as the lines list it ("6 l-bent deck spoke and horse poles, 1 hub collar").
      next = `Bend ${listWords(order.map(name => {
        const n = pieces.filter(kp => nameOf(kp) === name).length;
        const sized = /^wire \((\d+) mm\)$/.exec(name);
        return sized ? `${n} wire ${sized[1]} mm` : `${n} ${pluralPhrase(name, n)}`;
      }))}.`;
    }
    if (order.length > 1 && words(next) + words(tail) > 25) next = `Bend ${word} pieces and check them in your hand.`;
    // The note never says the title again ("Bend the stand legs." under "Bend the stand legs"): say how many,
    // alike. One sentence once per guide: a second step saying it takes the other wording.
    if (next.replace(/\.$/, '').toLowerCase() === step.title.toLowerCase()) {
      const said = (text: string) => usedNotes.has(text.toLowerCase());
      next = [`Bend ${word} alike and check them in your hand.`, `Check the ${word} alike in your hand.`].find(t => !said(t)) ?? `Bend ${word} alike and check them in your hand.`;
    }
    usedNotes.add(next.toLowerCase());
    step.note = step.note.replace(said[0], next);
  }
}

/**
 * When a ring's own step empties into another step, its winding line ("Two tight turns on the 2.1 mm drill bit.")
 * moves to the step now making the ring. The step note stays within 25 words: one sentence at a time, kept only
 * while it fits.
 */
function carryWindingNote(target: Step, source: Step): void {
  const said = (note: string, sentence: string) => note.toLowerCase().includes(sentence.toLowerCase());
  const add = (sentence: string) => {
    const candidate = `${target.note} ${sentence}`.trim().replace(/\s+/g, ' ');
    if (candidate.trim().split(' ').length <= 25) target.note = candidate;
  };
  for (const sentence of source.note.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean)) {
    if (!said(target.note, sentence)) add(sentence);
  }
}

/** What is on the table before each step, once the step order has settled. */
function resetPriors(units: GuideUnit[]): void {
  const pieces: number[] = [];
  const kinetic: number[] = [];
  const parts: string[] = [];
  for (const step of units.flatMap(u => u.steps)) {
    // A mounted step draws its seat / blade close up: its own wires are placed by this step (not prior wires), and
    // the frame wire the stick is soldered to is already standing.
    const sampleSet = new Set(step.mountedSample?.pieces ?? []);
    step.priorPieces = [...pieces];
    step.priorKineticPieces = kinetic.filter(n => !sampleSet.has(n));
    step.priorParts = [...parts];
    pieces.push(...step.pieces);
    kinetic.push(...step.kineticPieces);
    parts.push(...step.newParts);
  }
}

// ---- small text helpers used by the builders above ----

function stripThe(subject: string): string {
  return subject.replace(/^the /, '');
}
function singularSub(subject: string): string {
  return subject.replace(/ies$/, 'y').replace(/(ch|sh|x|z)es$/, '$1').replace(/s$/, '');
}
/** Plain names of loose kinetic wires, by piece number ("tower leg", "wheel spoke"). */
function pieceLabels(numbers: number[], kpByNum: Map<number, NumberedKineticPiece>, unitName = ''): Record<number, string> {
  return Object.fromEntries(numbers.map(n => [n, plainKineticTitle(kpByNum.get(n)?.name ?? '') || unitTopic(unitName).replace(/s$/, '') || 'wire']));
}
/** The name a loose kinetic piece goes by: the label without its size, in plain lowercase words. */
function plainKineticTitle(name: string): string {
  if (/^(bent|straight|curved) wire/i.test(name) || /^(brass ring|wing outline)\b/i.test(name)) return '';
  const clean = stripTrailingMm(plainGuideWording(name))
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\bl-?bent\s+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return /^(bent|straight|curved) wire$|^brass ring$|^wire$/.test(clean) ? '' : clean;
}


function bendTitle(subject: string): string {
  const clean = stripThe(subject);
  if (/(s|ies)$/.test(clean) && !/pieces$|wires$/.test(clean)) return `Bend the ${clean}`;
  return /pieces$|wires$/.test(clean) ? `Bend the ${clean}` : `Bend the ${singularSub(clean)} pieces`;
}
/** Plain alternatives when one bend title comes up twice in a guide ("Bend the wing outline wires"). */
function bendAlts(subject: string): string[] {
  const clean = stripThe(subject).replace(/ pieces$/i, '');
  return [
    `Bend the ${clean} wires`,
    `Bend the ${clean} wire`,
    `Bend every ${clean} wire`,
    `Shape the ${clean} wires`,
    `Form the ${clean} wires`,
    `Curve the ${clean} wires`,
    `Bend the ${clean} by hand`,
    `Bend the ${clean}, all alike`,
  ];
}
function plainKineticName(name: string): string {
  const clean = stripTrailingMm(name).replace(/\s*\([^)]*\)\s*$/, '').replace(/\s*\(dia [^)]*\)/, '');
  return /^(bent|straight|curved) wire$/i.test(clean) ? '' : clean.toLowerCase();
}
function shortPanelName(panel: FlatPanel, kpByNum: Map<number, NumberedKineticPiece>, fallback: string): string {
  const names = [...new Set(panel.pieceNumbers.map(n => plainKineticName(kpByNum.get(n)?.name ?? '')))].filter(Boolean);
  if (!names.length) return unitTopic(fallback);
  const plainNames = names.filter(name => !/^(brass ring|2-turn brass|2-turn collar|eyelet slip)/.test(name));
  if (plainNames.length === 0) return 'ring';
  return plainNames[0];
}
/** Does a panel hold a wound eye, a collar or a slip bearing (a ring's partner), not only plain wire shapes? */
function panelHasEye(panel: FlatPanel, kpByNum: Map<number, NumberedKineticPiece>): boolean {
  return panel.pieceNumbers.some(n => kpByNum.get(n)?.kind === 'wound-eye');
}
function panelSubject(panel: FlatPanel, kpByNum: Map<number, NumberedKineticPiece>, fallback: string): string {
  const name = shortPanelName(panel, kpByNum, fallback);
  // A panel of plain rings also holds the eyes they carry: "ring and slip-contact eye", not "ring".
  if (name === 'ring' && panelHasEye(panel, kpByNum)) return 'ring and slip-contact eye';
  return name;
}
function kpName(kp: NumberedKineticPiece): string {
  return plainKineticName(kp.name);
}
/** The one word a line uses for a piece: a chrome ring says "ring", not "ring (ground)" or "ring (fused plus)". */
function plainShapeName(name: string | undefined): string {
  return stripTrailingMm(name ?? '').replace(/\s*\([^)]*\)\s*$/, '').replace(/\bl-?bent\s+/gi, '').trim();
}
/** One piece by name: "d-shaft coupling hub collars" -> "d-shaft coupling hub collar", "bolts" -> "bolt". */
function singularPhrase(phrase: string): string {
  // Only the last word ever carries the plural, hyphen or not ("hub collars", "d-shaft coupling collars").
  const match = /^(.*?)([A-Za-z]+)(\)?)$/.exec(phrase);
  if (!match) return phrase;
  const [, before, word, close] = match;
  const lower = word.toLowerCase();
  const singular = /ies$/.test(lower) ? `${word.slice(0, -3)}y`
    : /(ch|sh|x|z|ss)es$/.test(lower) ? word.slice(0, -2)
      : /[^s]s$/.test(lower) ? word.slice(0, -1)
        : word;
  return `${before}${singular}${close}`;
}
/** "83 mm  horse pole": the cut length and the real piece name; an unnamed bent wire says nothing but its length. */
function kpLine(kp: NumberedKineticPiece): string {
  const name = kpName(kp);
  return `#${kp.number}  ${shortMm(kp.cutLengthMm)}${name ? `  ${name}` : ''}`;
}
/** Short name of a unit's work, first thing only: "A-frame towers", "Split-axle wheel", "Hanging lighted seats". */
function unitTopic(name: string): string {
  const first = name.replace(/\s*\([^)]*\)/g, ' ').split(/\s+(?:and|with|on)\s+/i)[0].trim();
  const words = first.replace(/\bN20\b\s*/g, '').split(/\s+/).slice(0, 4);
  const phrase = words.join(' ').replace(/\s*\([^)]*\)/g, '');
  return phrase.charAt(1) === '-' ? phrase : phrase.charAt(0).toLowerCase() + phrase.slice(1);
}
/** "Place the resistors and small parts" style part line for a passive/sensitive part. */
function partLine(id: string, spec: Spec, parts: Parts, name?: string): string {
  const part = spec.parts.find(p => p.id === id)!;
  const shown = name ?? shortName(plainPartName(spec, id, parts));
  if (isResistorPart(part)) {
    const label = (part.label ?? '').trim();
    const value = /^(\d+(?:\.\d+)?)\s*([kKmM])?(?:\s*(?:Ω|ohms?))?/i.exec(label);
    const ohms = value ? `${value[1]}${value[2] ? value[2].toLowerCase() : 'Ω'}` : '';
    // "150 ohm resistor 1" already says the value: never print it twice ("150 ohm resistor 1 150Ω").
    if (ohms && !/\d+\s*(?:k\s*)?ohms?\b|Ω/i.test(shown)) return `${shown} ${ohms}`;
  }
  return shown;
}
/** Short note for a flat panel step. */
function panelNote(batch: FlatPanel[][], panelCount: number): string {
  if (batch.length === 1 && batch[0].length > 1) return `Make ${batch[0].length} the same and stack them to check they sit flat.`;
  const pieces = batch.reduce((sum, g) => sum + g[0].pieceNumbers.length, 0);
  return `Tape the ${plural(pieces, 'wire')} on the 1:1 drawing and solder every filled dot.`;
}
/** A piece end as it reads in a title: no pin or leg words, no number ("150 ohm red uplight resistor" stays). */
function tidyEnd(end: string): string {
  return end
    .replace(/^under /, '')
    .replace(/\s+(pin \d+|\(\+\)|\(-\)|leg|middle|end leg|short|long|tab).*$/i, '')
    .replace(/\s+\d+\s*$/, '')
    .replace(/(lamp )?led\s*\d*$/i, 'LED')
    .replace(/^(\d+\s*mm\s*)?(red|green|blue|yellow|orange|white|warm white) /i, '$2 ')
    .replace(/^.*\s(?=resistor)/i, '')
    .replace(/^\d+(?:\.\d+)?\s*(?:mA|k|Ω)?\s+(resettable PTC |resettable |fast PTC |fast |PTC )?fuse$/i, 'fuse')
    .replace(/^.*\s(?=fuse$)/i, '')
    .trim();
}
/** Part names in a title keep their capitals ("CD4017", "N20", "USB-C", "10uF"); plain typing words stay lowercase. */
function keepPartCapitals(text: string): string {
  return text
    .replace(/\b(ne|tl|cd|usb|ptc|pwm)(\d+[a-z]*)(\b|$)/g, (_, a: string, b: string) => `${a.toUpperCase()}${b}`)
    .replace(/\b(\d+)uf\b/g, '$1uF')
    .replace(/\bn(\d+)\b/g, 'N$1');
}
/** The short name a part is called in a title ("red LED", "10k resistor", "CD4017 chip"); the first word is lowercased, capitals in the name stay. */
function titlePartName(name: string): string {
  const clean = keepPartCapitals(name);
  const first = clean.split(' ')[0];
  return /^[A-Z]{2,}$/.test(first) || /^[A-Z]+\d/.test(clean) ? clean : clean.charAt(0).toLowerCase() + clean.slice(1);
}
/** One word a title can carry for a part: "LED" for any LED, else the last word ("resistor", "capacitor", "chip"). */
function titleWord(name: string): string {
  const clean = titlePartName(name);
  if (/powerboost/i.test(clean)) return 'PowerBoost';
  if (/(^|\s)LED$/i.test(clean)) return 'LED';
  const words = clean.split(' ').filter(word => !/^\d+$/.test(word));
  const word = words.at(-1)!;
  return /\d/.test(word) && words.length > 1 ? words[0] : word;
}
/** "10 ohm 2 W ballast resistor" → "resistor". */
function headWord(name: string): string {
  return name.replace(/^(\d+(?:\.\d+)?\s*(?:k|Ω|ohms?)\s+)/i, '').split(/\s+/).at(-1)!;
}
function singularWord(word: string): string {
  return word.replace(/ies$/, 'y').replace(/s$/, '');
}

/** "six" for a count below twenty, else the digits. */
function ordinalWord(count: number): string {
  return ({ 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth', 6: 'sixth', 7: 'seventh', 8: 'eighth', 9: 'ninth', 10: 'tenth' } as Record<number, string>)[count] ?? `number ${count}`;
}
function numberWord(count: number): string {
  return ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'][count] ?? String(count);
}
/** Where the ends of alike bent pieces go, from the pieces they touch: "Six go from the roof apex hub collar to the roof ring." */
function whereTheyGo(pieces: NumberedKineticPiece[], touches: PieceTouch[]): string {
  if (pieces.length < 2) return '';
  const names = new Set(pieces.map(p => p.number));
  const endsOf = (kp: NumberedKineticPiece) =>
    touches.filter(t => t.a === kp.number || t.b === kp.number)
      .map(t => ({ other: t.a === kp.number ? t.b : t.a, at: t.at }))
      .filter(e => !names.has(e.other));
  const pairs = pieces.map(kp => {
    const ends = endsOf(kp);
    if (ends.length !== 2 || ends[0].other === ends[1].other) return undefined;
    // Each end is named by the piece it lands on: upper end first reads as "roof hub to roof ring".
    const [low, high] = ends[0].at[2] <= ends[1].at[2] ? ends : [ends[1], ends[0]];
    return [high.other, low.other] as const;
  });
  const first = pairs[0];
  if (!first || pairs.some(pair => !pair || pair[0] !== first[0] || pair[1] !== first[1])) return '';
  return ` ${capitalise(numberWord(pieces.length))} go from the ${nextName(first[0])} to the ${nextName(first[1])}.`;
}
const pieceHeight = new Map<string, number>();
function nextName(number: number): string {
  return pieceNameByNumber.get(number) ?? 'next piece';
}
const pieceNameByNumber = new Map<number, string>();
/** Sets the plain name and height of every kinetic piece, so a note can name a piece it meets and tell which end is lower. */
/** Closest distance between two polylines. */
function polylineDistance(a: readonly V3[], b: readonly V3[]): number {
  let best = Infinity;
  for (let i = 0; i < a.length - 1; i++) {
    for (let j = 0; j < b.length - 1; j++) {
      const c = segmentClosest3(a[i][0], a[i][1], a[i][2], a[i + 1][0], a[i + 1][1], a[i + 1][2], b[j][0], b[j][1], b[j][2], b[j + 1][0], b[j + 1][1], b[j + 1][2]);
      if (c.dist < best) best = c.dist;
    }
  }
  return best;
}
/** Distance from a point to a polyline. */
/** The point of the polyline closest to p: the spot on the wire a joint sits on. */
function nearestPointOnPolyline(p: V3, corners: readonly V3[]): V3 {
  let best: V3 = corners[0] ?? p;
  let bestD = Infinity;
  for (let i = 0; i < corners.length - 1; i++) {
    const a = corners[i], b = corners[i + 1];
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2)) : 0;
    const q: V3 = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    if (d < bestD) { bestD = d; best = q; }
  }
  return best;
}
function pointToPolylineDistance(p: V3, corners: readonly V3[]): number {
  let best = Infinity;
  for (let i = 0; i < corners.length - 1; i++) {
    const a = corners[i], b = corners[i + 1];
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2)) : 0;
    best = Math.min(best, Math.hypot(a[0] + ab[0] * t - p[0], a[1] + ab[1] * t - p[1], a[2] + ab[2] * t - p[2]));
  }
  return best;
}
/** Two pieces soldered together: some segment pair comes as close as the panel finder's touch tolerance. */
function kineticTouches(a: NumberedKineticPiece, b: NumberedKineticPiece): boolean {
  return polylineDistance(a.corners, b.corners) <= Math.max(0.9, (a.wireDiameterMm + b.wireDiameterMm) * 0.72);
}
/** A wire that passes through the hole of a ring or wound eye: the ring's centre is on the wire. */
function threadedThroughRing(wire: NumberedKineticPiece, ring: NumberedKineticPiece): boolean {
  if (!ring.ringCenter || ring.ringRadiusMm === undefined || !ring.ringAxis) return false;
  const c = ring.ringCenter;
  let best = Infinity;
  for (let i = 0; i < wire.corners.length - 1; i++) {
    const a = wire.corners[i], b = wire.corners[i + 1];
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((c[0] - a[0]) * ab[0] + (c[1] - a[1]) * ab[1] + (c[2] - a[2]) * ab[2]) / len2)) : 0;
    best = Math.min(best, Math.hypot(a[0] + ab[0] * t - c[0], a[1] + ab[1] * t - c[1], a[2] + ab[2] * t - c[2]));
  }
  return best <= ring.ringRadiusMm;
}
/** True when a piece already has somewhere to be: on the table, on a part, or on a piece already standing. */
function kineticAnchored(kp: NumberedKineticPiece, placedKps: readonly NumberedKineticPiece[], built: Built, tableZ: number): boolean {
  if (kp.corners.some(c => c[2] <= tableZ + 0.6)) return true;
  if (supportedPartOf(kp.corners, built, 14)) return true;
  const tol = Math.max(0.9, kp.wireDiameterMm);
  const touchesBox = built.parts.some(bp => {
    const [x0, x1, y0, y1, z0, z1] = bp.box;
    return kp.corners.some(c => Math.hypot(Math.max(0, x0 - c[0], c[0] - x1), Math.max(0, y0 - c[1], c[1] - y1), Math.max(0, z0 - c[2], c[2] - z1)) <= tol);
  });
  if (touchesBox) return true;
  for (const other of placedKps) {
    if (kineticTouches(kp, other)) return true;
    if (threadedThroughRing(kp, other) || threadedThroughRing(other, kp)) return true;
  }
  return false;
}
/** The plain name a step note calls a piece by ("roof ring", "roof apex hub collar"). */
export function kineticPiecePlainName(kp: Pick<NumberedKineticPiece, 'name'>): string {
  return plainKineticTitle(kp.name) || kp.name;
}
export function nameKineticPieces(pieces: NumberedKineticPiece[]): void {
  pieceNameByNumber.clear();
  pieceHeight.clear();
  for (const kp of pieces) {
    const name = kineticPiecePlainName(kp);
    pieceNameByNumber.set(kp.number, name);
    const z = kp.joints.length ? kp.corners.reduce((s, c) => s + c[2], 0) / kp.corners.length : 0;
    if (!pieceHeight.has(name)) pieceHeight.set(name, z);
  }
}
function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
/** The title of a wire step: what the step wires, named by the parts and pieces it lands on. */
function wireTitle(group: Piece[], lines: PieceLine[], allSleeved: boolean, frameNums: ReadonlySet<number>, spec: Spec, parts: Parts, knownParts: ReadonlySet<string>, usedTitles: Set<string>, allLegs: readonly LegConnection[]): string {
  const first = group[0];
  const legsHere = allLegs.filter(leg => leg.reachesPieces.some(n => group.some(p => p.number === n)));
  if (allSleeved) return sleevedTitle(group, lines, spec, parts, knownParts, usedTitles, allLegs);
  if (first.kind === 'gnd' && group.some(p => frameNums.has(p.number))) return uniqueTitle('Wire the ground rail', usedTitles, 'Wire the ground rails');
  const ends = lines.map(line => lineEnds(line.text));
  const under = ends.flat().filter(end => end.startsWith('under '));

  // Parts this step's wires land on (pins only).
  const landed = new Map<string, { count: number; name: string; type: string }>();
  const land = (part: string) => {
    const name = plainPartName(spec, part, parts);
    const entry = landed.get(name) ?? { count: 0, name, type: typeOf(spec, part) };
    entry.count++;
    landed.set(name, entry);
  };
  for (const p of group) {
    for (const j of p.joints) {
      for (const pin of j.pins) if (knownParts.has(pin.part)) land(pin.part);
      for (const leg of j.legs) if (knownParts.has(leg.part)) land(leg.part);
    }
  }
  for (const leg of legsHere) if (leg.reachesPieces.some(n => group.some(p => p.number === n))) land(leg.part);

  // 1. Ground drops only: every wire is a ground ("Wire the grounds"), whatever parts they hang from.
  if (group.every(p => leadWord(p) === 'ground')) {
    const groundKinds = [...new Set([...landed.values()].map(e => titleWord(e.name).replace(/^cell$/i, 'battery')))];
    return uniqueTitle('Wire the grounds', usedTitles, ...groundKinds.map(kind => `Wire the ${kind} ground`), 'Wire the ground wires', 'Wire the ground drops', 'Wire the ground leads');
  }

  // 2. Wires that land on LEDs: name the LEDs ("Wire the red LEDs", "Wire the orange and yellow LEDs"),
  //    with the other parts they land on when there are any ("Wire the green LEDs and resistor").
  const leds = [...landed.values()].filter(e => isPiecePart(e.type) && /\bled\b/i.test(e.name));
  if (leds.length > 0) return ledTitle(leds, [...landed.values()].filter(e => !isPiecePart(e.type)), usedTitles);

  // 3. Legs and feet under parts: say which parts.
  if (under.length > 0) return underTitle(under, group, usedTitles, `${first.diameter.toFixed(1)} mm`);

  // 3. Parts named by the pins the wires land on: list every kind of part, joined by "and"
  //    ("Wire the transistor and resistor", "Wire the resistor, chip and knob").
  const ranked = [...landed.values()].sort((a, b) => b.count - a.count);
  if (ranked.length > 0) {
    const kinds = [...new Set(ranked.map(e => titleWord(e.name).replace(/^cell$/i, 'battery')))];
    const candidates = kindTitles(kinds);
    if (candidates.length > 0) return uniqueTitle(candidates[0], usedTitles, ...candidates.slice(1));
    // Too many kinds for six words: name the smallest set of kinds that touches every wire of the step.
    const perWire = group.map(p => landingKinds(p, spec, parts, knownParts, legsHere));
    const chosen: string[] = [];
    let uncovered = perWire.filter(list => list.length > 0);
    while (uncovered.length > 0) {
      const score = new Map<string, number>();
      for (const list of uncovered) for (const k of list) score.set(k, (score.get(k) ?? 0) + 1);
      const best = [...score.entries()].sort((a, b) => b[1] - a[1])[0][0];
      chosen.push(best);
      uncovered = uncovered.filter(list => !list.includes(best));
    }
    const coverCandidates = kindTitles(chosen);
    if (coverCandidates.length > 0) return uniqueTitle(coverCandidates[0], usedTitles, ...coverCandidates.slice(1));
    if (leadWord(first) === 'ground' || ranked[0].type === 'resistor') {
      return uniqueTitle(`Wire the ${kinds[0]} ground`, usedTitles, ...kinds.map(k => `Wire the ${k} ground`), 'Wire the ground wires');
    }
    return uniqueTitle(`Wire the ${kinds[0]}`, usedTitles, ...kinds.map(k => `Wire the ${k}`), `Wire the ${kinds[0]} wires`);
  }

  // 4. No part pins: the wire joins two named ends ("Wire the 555 chip to the 10k resistor").
  const pairs = ends.filter(pair => pair.length === 2).map(pair => [tidyEnd(pair[0]), tidyEnd(pair[1])] as const)
    .filter(([a, b]) => a && b && a !== b);
  if (pairs.length === 1) {
    const [a, b] = pairs[0];
    const named = [a, b].map(end => keepPartCapitals(end.replace(/^#\d+$/, '').replace(/\s*\d+$/, '')));
    if (named.every(end => end && !/^(#\d+|table|signal)$/.test(end))) return pairTitle(named[0], named[1], usedTitles);
    const real = named.find(end => end && !/^(#\d+|table|signal)$/.test(end));
    if (real) return uniqueTitle(`Wire the ${real}`, usedTitles, `Wire the ${titleWord(real)}`);
  }

  // 5. Fallback: the wires come from the supply or from the net's kind.
  const leads = new Set(group.map(leadWord));
  if (leads.size === 1) return uniqueTitle(`Wire the ${[...leads][0]} wires`, usedTitles, `Solder the ${[...leads][0]} wires`);
  return uniqueTitle('Wire the part wires', usedTitles, 'Wire the short wires');
}
/** Title for wires that land on LEDs: the LED colours, plus the other parts they land on when there are some. */
/** True title candidates for a step whose wires land on these kinds of part ("LED:red", "chip"), six words at most.
 *  Every candidate names every kind (LED colours may fall back to plain "LEDs"), so no line contradicts its title. */
function kindTitles(kinds: string[]): string[] {
  const colours = [...new Set(kinds.filter(k => k.startsWith('LED:')).map(k => k.slice(4)))];
  const others = [...new Set(kinds.filter(k => !k.startsWith('LED:')))];
  const six = (text: string) => text.split(/\s+/).length <= 6;
  const join = (list: string[]) => (list.length <= 1 ? list.join('') : list.length === 2 ? `${list[0]} and ${list[1]}` : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
  const ledPhrases: string[] = [];
  if (colours.length > 0) {
    if (colours.length <= 3) {
      const orders = colours.length === 1 ? [colours] : colours.length === 2 ? [colours, [...colours].reverse()] : [colours, [colours[0], colours[2], colours[1]]];
      for (const order of orders) ledPhrases.push(`${join(order)} LEDs`);
    }
    ledPhrases.push('LEDs');
  }
  const otherPhrase = join(others);
  const out: string[] = [];
  if (ledPhrases.length && others.length) {
    for (const led of ledPhrases) out.push(`Wire the ${led} and ${otherPhrase}`, `Wire the ${otherPhrase} and ${led}`);
  } else if (ledPhrases.length) {
    for (const led of ledPhrases) out.push(`Wire the ${led}`, `Wire the ${led} leads`);
  } else if (others.length) {
    out.push(`Wire the ${otherPhrase}`);
    if (others.length === 2) out.push(`Wire the ${others[0]} to the ${others[1]}`, `Wire the ${others[1]} to the ${others[0]}`);
    out.push(`Wire the ${otherPhrase === others[0] ? others[0] : otherPhrase} leads`);
  }
  return out.filter(six);
}
/** Title for wires that land on LEDs: the LED colours, plus the other parts they land on. */
function ledTitle(leds: { name: string }[], others: { name: string }[], usedTitles: Set<string>): string {
  const kinds = [
    ...new Set([
      ...leds.map(e => `LED:${/(red|green|blue|yellow|orange|white|amber)/i.exec(e.name)?.[1]?.toLowerCase() ?? 'any'}`),
      ...others.map(e => titleWord(e.name).replace(/^cell$/i, 'battery')),
    ]),
  ];
  const candidates = kindTitles(kinds);
  if (candidates.length === 0) return uniqueTitle('Wire the LEDs', usedTitles, 'Wire the LED wires', 'Wire the LED legs', 'Wire the LED leads');
  return uniqueTitle(candidates[0], usedTitles, ...candidates.slice(1));
}
/** "Wire the A to the B", short name first so the title stays within six words. */
function pairTitle(a: string, b: string, usedTitles: Set<string>): string {
  const words = (text: string) => 3 + text.split(/\s+/).length;
  const bare = (text: string) => text.replace(/\s+\d+$/, '');
  const [left, right] = words(a) <= words(b) ? [a, b] : [b, a];
  if (titleWord(a) === titleWord(b)) return uniqueTitle(`Wire the ${bare(left)}`, usedTitles, `Wire the ${bare(right)}`, `Wire the ${titleWord(a)} to the ${titleWord(b)}`);
  const title = `Wire the ${left} to the ${right}`;
  if (words(left) <= 3 && words(right) <= 3) return uniqueTitle(title, usedTitles, `Wire the ${titleWord(left)} to the ${right}`);
  if (words(left) <= 3) return uniqueTitle(`Wire the ${left} to the ${titleWord(right)}`, usedTitles, `Wire the ${titleWord(right)}`);
  if (words(right) <= 3) return uniqueTitle(`Wire the ${right} to the ${titleWord(left)}`, usedTitles, `Wire the ${titleWord(left)}`);
  return uniqueTitle(`Wire the ${titleWord(left)} to the ${titleWord(right)}`, usedTitles, `Wire the ${titleWord(right)}`);
}
/** The kinds of part a wire lands on ("LED:red", "chip", "resistor"), sorted: two wires with the same list are one job. */
function landingKinds(piece: Piece, spec: Spec, parts: Parts, known: ReadonlySet<string>, legs: readonly LegConnection[]): string[] {
  const kinds = new Set<string>();
  const add = (partId: string) => {
    if (!known.has(partId)) return;
    const name = plainPartName(spec, partId, parts);
    const colour = /(red|green|blue|yellow|orange|white|amber)\b/i.exec(name)?.[1]?.toLowerCase();
    if (isPiecePart(typeOf(spec, partId)) && /\bled\b/i.test(name)) kinds.add(`LED:${colour ?? 'any'}`);
    else kinds.add(titleWord(name).replace(/^cell$/i, 'battery'));
  };
  for (const j of piece.joints) {
    for (const pin of j.pins) add(pin.part);
    for (const leg of j.legs) add(leg.part);
  }
  for (const leg of legs) if (leg.reachesPieces.includes(piece.number)) add(leg.part);
  return [...kinds].sort();
}
function leadWord(piece: Piece): string {
  return piece.kind === 'gnd' ? 'ground' : piece.kind === 'pwr' ? 'plus' : 'signal';
}
/** Title for the short legs and feet under parts: one part names its legs ("Stand the PowerBoost legs"), several are a count and wire size. */
function underTitle(under: string[], group: Piece[], usedTitles: Set<string>, size: string): string {
  const names = [...new Set(under.map(end => tidyEnd(end)))];
  const heads = names.map(headWord);
  if (heads.length === 1) {
    if (heads[0].toLowerCase() === 'cell') return uniqueTitle('Wire the battery ground', usedTitles, 'Stand the battery cradle');
    return uniqueTitle(`Stand the ${legWord(heads[0])} legs`, usedTitles, `Wire the ${legWord(heads[0])} legs`);
  }
  if (heads.length === 2) {
    const two = heads.map(name => legWord(name)).join(' and ');
    if (two.split(/\s+/).length + 2 <= 6) return uniqueTitle(`Stand the ${two} legs`, usedTitles, `Wire the ${two} legs`);
  }
  if (heads.length === 3 && heads.join(' ').length < 40) {
    const three = heads.map(name => legWord(name)).join(', ');
    if (three.split(/\s+/).length + 2 <= 6) return uniqueTitle(`Stand the ${three} legs`, usedTitles, `Wire the ${three} legs`);
  }
  const count = `${group.length} ${size}`;
  return uniqueTitle(`Wire the legs under ${group.length} parts`, usedTitles, `Stand the legs under ${group.length} parts`, `Wire the ${count} wire legs`, `Stand the ${count} wire legs`);
}
function legWord(head: string): string {
  return /^(board|holder|switch)$/i.test(head) ? head.toLowerCase() : singularWord(head);
}
/** Title of the step that places the heat-sensitive parts: every kind of part it places is named. */
function partsStepTitle(ids: string[], spec: Spec): string {
  const has = (test: (type: string) => boolean) => ids.some(id => test(typeOf(spec, id)));
  const isChip = (type: string) => type === 'ne555' || type.startsWith('kc-dip-');
  const isLed = (type: string) => type === 'led' || type.startsWith('kc-led-') || type.startsWith('led-filament-');
  const isPico = (type: string) => type === 'pico' || type.startsWith('kc-pico');
  const battery = has(type => isTabbed18650Part({ type })) ? 'battery' : '';
  const rest = [
    has(isChip) ? 'chips' : '',
    has(isLed) ? 'LEDs' : '',
    has(isPico) ? 'Pico' : '',
    has(type => !isChip(type) && !isLed(type) && !isPico(type) && !isTabbed18650Part({ type })) ? 'boards' : '',
  ].filter(Boolean);
  const verb = battery ? 'Stand' : 'Fit';
  const lead = battery && rest.length ? `the ${battery} and ${rest[0]}` : battery ? 'the battery' : rest.length ? `the ${rest.join(' and ')}` : 'the parts';
  return `${verb} ${lead}`.split(' ').length <= 6 ? `${verb} ${lead}` : `${verb} the ${rest.at(-1)}`;
}
/** A group of sleeved leads, named by the parts they join: "Wire the motor to the board", "Wire the switch to the fuse". */
function sleevedTitle(group: Piece[], lines: PieceLine[], spec: Spec, parts: Parts, knownParts: ReadonlySet<string>, usedTitles: Set<string>, allLegs: readonly LegConnection[]): string {
  const ends = lines.flatMap(line => lineEnds(line.text));
  const joined = ends.flatMap(end => end.split(' to ')).map(end => end.replace(/, joins.*$/, '').trim()).filter(end => end !== 'sleeve');
  const onlyBatteryAndFuse = joined.length > 0 && joined.every(end => /18650|cell|battery|fuse/i.test(end) || /^#\d+$/.test(end));
  if (onlyBatteryAndFuse && /18650|cell|battery/i.test(joined.join(' ')) && /fuse/i.test(joined.join(' '))) {
    return uniqueTitle('Wire the battery to the fuse', usedTitles, 'Wire the battery to the fuse holder');
  }
  // What the step connects: the parts its wire ends land on, most frequent first.
  const counts = new Map<string, number>();
  for (const piece of group) {
    for (const kind of new Set(landingKinds(piece, spec, parts, knownParts, allLegs))) {
      const name = kind.startsWith('LED:') ? 'LED' : kind;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const kinds = [...counts.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b));
  const six = (text: string) => text.split(/\s+/).length <= 6;
  const join = (list: string[]) => (list.length <= 1 ? list.join('') : list.length === 2 ? `${list[0]} and ${list[1]}` : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
  // Plain words for the parts a sleeved pair joins: the board, the motor, the fuse.
  const word = (kind: string, short = false) => {
    if (kind === 'board') return short ? 'board' : 'speed board';
    if (kind === 'gearmotor') return 'motor';
    if (kind === 'holder') return 'fuse';
    return kind;
  };
  const candidates: string[] = [];
  if (kinds.length === 2) {
    for (const [a, b] of [[kinds[0], kinds[1]], [kinds[1], kinds[0]]]) {
      for (const short of [false, true]) {
        const text = `Wire the ${word(a, short)} to the ${word(b, short)}`;
        if (six(text)) candidates.push(text);
      }
    }
  }
  for (const text of kindTitles(kinds)) candidates.push(text);
  if (kinds.length > 2) candidates.push(`Wire the ${join(kinds.slice(0, 2))}`, `Wire the ${join(kinds.slice(0, 3))}`);
  const picked = candidates.filter((text) => six(text) && titleOk(plainTitle(text)));
  if (picked.length > 0) return uniqueTitle(picked[0], usedTitles, ...picked.slice(1));
  return uniqueTitle(`Wire the ${word(kinds[0])}`, usedTitles, `Wire the ${word(kinds[0])} wires`);
}
function lineEnds(text: string): string[] {
  return text.replace(/^#\d+\s+\d+ mm\s+/, '').replace(/, joins .*$/, '').split(' to ').map(s => s.trim());
}
function wireNote(allSleeved: boolean, holdingAid: HoldingAid, first: Piece, tableZ: number, heatSensitiveStage: boolean, spec: Spec, group: Piece[]): string {
  if (allSleeved) return 'Cover every bare joint.';
  const height = Math.max(0, first.corners[0][2] - first.diameter / 2 - tableZ);
  const notes: string[] = [];
  if (holdingAid === 'block') notes.push('Stand each foot on its cross, square on a metal block.');
  if (holdingAid === 'tape' && height > 0.5 && first.kind !== 'gnd') notes.push(`Rest the wires ${shortMm(height)} above the table and tape them flat.`);
  const hasChip = spec.parts.some(p => typeOf(spec, p.id) === 'ne555' || typeOf(spec, p.id).startsWith('kc-dip-'));
  const heat = heatSensitiveStage && group.some(p => p.joints.some(j => j.pins.some(pin => isPiecePart(typeOf(spec, pin.part)) || typeOf(spec, pin.part) === 'ne555' || typeOf(spec, pin.part).startsWith('kc-dip-'))));
  if (heat) notes.push(hasChip ? 'Touch the iron to chip and LED legs 2 seconds at most.' : 'Touch the iron to LED legs 2 seconds at most.');
  return notes.slice(0, 2).join(' ');
}
function firstPowerNote(design: Design, fastFuse: string): string {
  const { spec } = design;
  const selfBoard = selfPoweredBoardName(spec);
  if (selfBoard) return `Plug a USB cable into the ${selfBoard}.`;
  const hasUsbc = spec.parts.some(p => p.type === 'af-4090-usbc-breakout');
  const hasCell = spec.parts.some(p => isCell(spec, p.id));
  const hasCoin = spec.parts.some(p => p.type.startsWith('kc-keystone-10') || p.type === 'kc-keystone-500');
  const hasAA = spec.parts.some(p => p.type === 'kc-keystone-2462-2xaa');
  const hasHolder = spec.parts.some(p => p.type === 'kc-batteryholder-18650' || p.type === 'holder-18650-open');
  const fuseFirst = fastFuse ? `Fit the ${fastFuse} first. ` : '';
  if (hasCoin) return `${fuseFirst}Fit the coin cell, plus up, last.`;
  if (hasAA) return `${fuseFirst}Fit the two AA cells last.`;
  if (hasHolder) return `${fuseFirst}Fit the 18650 cell last, as marked.`;
  if (hasUsbc) return `${fuseFirst}Plug the USB-C socket into a 5 V USB port.`;
  if (hasCell) return `${fuseFirst}Connect the cell.`;
  return `${fuseFirst}Connect power.`;
}

/** Length (mm) of a polyline path. */
function pathLengthMm(path: readonly V3[]): number {
  let sum = 0;
  for (let i = 1; i < path.length; i++) sum += distanceBetween(path[i - 1], path[i]);
  return sum;
}

/**
 * One line per flexible lead (a soft wire path: a coloured hookup wire or a servo cable): its colour or wire
 * function, its cut length and the two ends it joins, named from the parts they land on (the header pin and the
 * motor tab, the header pin and the servo grommet). The ends are found where the path ends: the nearest part pin
 * within 10 mm, else the nearest part (the servo's grommet).
 */
function softLeadLines(spec: Spec, built: Built, parts: Parts, softWires: readonly { description: string; colours?: readonly string[]; paths: readonly (readonly V3[])[] }[], movingPieces: readonly { sourceId: string; corners: readonly V3[] }[] = []): string[] {
  const pinWorld: { at: V3; name: string }[] = [];
  for (const bp of built.parts) {
    const sp = spec.parts.find(p => p.id === bp.id);
    const meta = parts[bp.type];
    if (!sp || !meta?.pins) continue;
    for (const [pin] of meta.pins) {
      const at = pinPoint(built, parts, { part: bp.id, pin }, spec);
      if (!at) continue;
      const pinName = plainPinName(sp, pin, true);
      const pinWord = /^\d+$/.test(pinName) ? `pin ${pinName}` : pinName;
      pinWorld.push({ at, name: `${shortName(plainPartName(spec, bp.id, parts))} ${pinWord}` });
    }
  }
  const partShort = (bp: Built['parts'][number]) => shortName(plainPartName(spec, bp.id, parts));
  const endName = (p: V3): string | undefined => {
    let bestPin: { name: string; d: number } | undefined;
    for (const pw of pinWorld) { const d = distanceBetween(pw.at, p); if (d <= 10 && (!bestPin || d < bestPin.d)) bestPin = { name: pw.name, d }; }
    if (bestPin) return bestPin.name;
    // A lead end on a moving wire (the gate arm): named by the moving piece it lands on.
    let bestPiece: { id: string; d: number } | undefined;
    for (const mp of movingPieces) { const d = pointToPolylineDistance(p, mp.corners); if (d <= 4 && (!bestPiece || d < bestPiece.d)) bestPiece = { id: mp.sourceId, d }; }
    if (bestPiece) return bestPiece.id.split('-').slice(1).slice(-2).join(' ');
    let bestPart: { bp: Built['parts'][number]; d: number } | undefined;
    for (const bp of built.parts) {
      const [x0, x1, y0, y1, z0, z1] = bp.box;
      const d = Math.hypot(Math.max(0, x0 - p[0], p[0] - x1), Math.max(0, y0 - p[1], p[1] - y1), Math.max(0, z0 - p[2], p[2] - z1));
      if (d <= 30 && (!bestPart || d < bestPart.d)) bestPart = { bp, d };
    }
    if (!bestPart) return undefined;
    return /servo/i.test(bestPart.bp.type) ? 'the servo grommet' : `the ${partShort(bestPart.bp)}`;
  };
  const lines: string[] = [];
  for (const sw of softWires) {
    const functions = /\(([^()]*,[^()]*)\)/.exec(sw.description)?.[1].split(',').map(s => s.trim()).filter(Boolean);
    sw.paths.forEach((path, i) => {
      if (path.length < 2) return;
      const a = endName(path[0]);
      const b = endName(path[path.length - 1]);
      const colour = sw.colours?.[i];
      const label = colour ? `${colour[0].toUpperCase()}${colour.slice(1)} lead` : functions && functions.length === sw.paths.length ? `Wire ${i + 1} (${functions[i]})` : /pigtail/i.test(sw.description) ? 'Pigtail' : /bridle/i.test(sw.description) ? 'Bridle' : `Lead ${i + 1}`;
      const len = Math.round(pathLengthMm(path));
      // A lead that lands on no part (the horsehead bridle: from the walking beam's horsehead arc onto the
      // polished rod) is named by the moving pieces it lands on.
      if (!a || !b) return;
      const runsUp = /up the (?:right )?([\w -]*?leg)/i.exec(sw.description)?.[1];
      lines.push(`${label}, ${len} mm: ${a} to ${b}${runsUp ? `, up the ${runsUp}, tie to the leg` : ''}`);
    });
  }
  return lines;
}
