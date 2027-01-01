// The plain-sheet words: one place that fixes the rules for titles, step notes and piece lines, so the
// builders and test/guide-plain.ts check the same thing.
import type { Joint, Piece } from './pieces.ts';
import { isResistorPart, plainPartName, plainPinName } from './words.ts';
import type { Parts, Spec } from '../types.ts';

/** Actions a title may open with. A title is the action on the thing. */
export const TITLE_VERBS = [
  'solder', 'bend', 'stand', 'wire', 'hang', 'join', 'fit', 'place', 'test', 'cut', 'wind', 'form', 'make',
  'mount', 'couple', 'connect', 'close', 'straighten', 'check', 'power', 'set', 'turn', 'shape', 'slide',
  'glue', 'tape', 'start', 'run', 'try', 'attach', 'tie', 'lock', 'hook', 'wrap', 'raise', 'spread',
  'finish', 'sand', 'fold', 'hold', 'over', 'link', 'trim', 'drill', 'twist', 'press', 'screw', 'clip',
  'add', 'build',
] as const;

/** Words and marks the plain sheet never uses. */
export const BANNED_WORDS: RegExp[] = [
  /\bverify\b/i, /\bensure\b/i, /\bseat\b/i, /\bplumb\b/i, /\btack\b/i, /\bD-hub\b/i, /\bkinematic\b/i,
  /\bHold:/i, /\bSolder:/i, /\bCheck:/i, /\bOverview\b/i, /\bGood to know\b/i,
  /\bNo faults found\b/i, /\bNot checked yet\b/i, /\(1 of \d+\)/, /\(2 of \d+\)/, /\(3 of \d+\)/, /\(4 of \d+\)/,
  /\btile \d+ of \d+\b/i, / — /, / · /, / → /, /←/, /×/, /–(?!\d)/, /\bpieces #\d+/i, /\bpiece #\d+/i,
  /\bruns from\b/i, /\bsoldered along the way\b/i, /\bwhat to buy\b/i, /\bnot to scale\b/i,
];

export function titleWords(title: string): string[] {
  return title.trim().split(/\s+/).filter(Boolean);
}

export const titleOk = (title: string) => {
  const words = titleWords(title);
  if (words.length < 2 || words.length > 6) return false;
  const first = words[0].toLowerCase().replace(/[^a-z]/g, '');
  if (!(TITLE_VERBS as readonly string[]).includes(first)) return false;
  return !/[#()]/.test(title);
};

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(word => /[A-Za-z0-9]/.test(word)).length;
}

/** The short sentence parts of a step that count as prose (everything except the piece and part lines). */
export function stepProseWords(step: { note: string }): number {
  return wordCount(step.note);
}

// Short names used on piece-list lines. The board is "speed board", the knob "speed knob", the chip "555 chip".
const SHORT_NAMES: [RegExp, string][] = [
  [/Raspberry Pi Pico/g, 'Pico'],
  [/555 timer chip/g, '555 chip'],
  [/18650 battery holder/g, '18650 holder'],
  [/1803BK speed board/g, 'speed board'],
  [/N20 gearmotor/g, 'motor'],
  [/electrolytic capacitor/g, 'capacitor'],
  [/ceramic capacitor/g, 'ceramic cap'],
  [/10k rotary speed knob/g, 'speed knob'],
  [/rotary speed knob/g, 'speed knob'],
  [/microphone board/g, 'mic board'],
  [/USB-C power socket/g, 'USB-C socket'],
  [/PowerBoost 1000C/g, 'PowerBoost'],
  [/power input/g, 'power'],
  [/\s*\([^)]*\)/g, ''],
];

export function shortName(name: string): string {
  let out = name;
  for (const [re, to] of SHORT_NAMES) out = out.replace(re, to);
  return out.replace(/\s+/g, ' ').trim();
}

/** True when a joint does not lie on the wire itself: next to another wire's end, or in mid-air. */
export function mixedJoin(joint: Joint, piece: Piece): boolean {
  if (joint.end) return false;
  if (joint.pins.length || joint.legs.length || joint.foot) return false;
  const ends = piece.corners;
  return joint.distance > 0.5 && piece.cutLength - joint.distance > 0.5 && ends.length > 0;
}

/** The ground frame pieces (closed ring, or ground rail and its arches). */
export function frameOf(pieces: Piece[]): Piece[] {
  const closedRing = pieces.filter(p => p.kind === 'gnd' && p.closed);
  if (closedRing.length > 0) return closedRing;
  const arches = pieces.filter(p => p.kind === 'gnd' && p.joints.some(j => j.foot) && !p.joints.some(j => j.pins.length));
  if (arches.length > 0) {
    const touched = new Set(arches.flatMap(p => p.joints.flatMap(j => j.pieces)));
    const rails = pieces.filter(p => p.kind === 'gnd' && touched.has(p.number) && !p.joints.some(j => j.foot) && !p.joints.some(j => j.pins.length));
    return [...rails.sort((a, b) => b.cutLength - a.cutLength), ...arches];
  }
  return pieces.filter(p => p.joints.some(j => j.foot) && !p.joints.some(j => j.pins.length));
}

/** Flips a piece end to end when its first end sits on a later piece. */
export function reversedLine(text: string): string {
  const m = /^(#\d+  [^ ]+ [^ ]+)  (.+)$/.exec(text);
  if (!m) return text;
  const parts = m[2].split(' to ');
  if (parts.length !== 2) return text;
  return `${m[1]}  ${parts[1]} to ${parts[0]}`;
}

/** Only the number of the first piece in a line is allowed to be out of order; true when the leading end is a later piece. */
export function leadsWithLaterPiece(text: string, own: number): boolean {
  const m = /^#\d+  [^ ]+ [^ ]+  #(\d+) to /.exec(text);
  return Boolean(m && Number(m[1]) > own);
}

/** "555 chip pin 7" for named pins; resistors are just their name; LED legs keep +/-. */
export function pieceEndName(spec: Spec, parts: Parts, pin: { part: string; pin: string }): string {
  const part = spec.parts.find(p => p.id === pin.part);
  if (!part) return pin.part;
  const name = shortName(plainPartName(spec, pin.part, parts));
  if (isResistorPart(part) || part.type === 'power') return name;
  const pinWord = plainPinName(part, pin.pin, true);
  if (part.type === 'ne555') return `${name} ${pinWord}`;
  if (/^GND$/i.test(pinWord)) return name;
  if (pinWord === 'leg' || pinWord === 'legs') return name;
  return `${name} ${pinWord}`;
}
