// Plain words for the bend and solder guide: zero internal IDs, net codes, or procedural stand-in jargon.
// Translates circuit specs into beginner-friendly names, chip pin numbers, LED polarity, resistor colour bands,
// shopping lists, and power checklist instructions (docs/POWER.md).
import { selfPoweredBoardName, selfPoweredBoardNote } from '../checks/complete.ts';
import { powerWarnings } from '../checks/danger.ts';
import { fastFusePhrase, pieceFastFuseMa, ptcRatingMa, SLIDE_SWITCH_RATING_MA } from '../checks/fuse.ts';
import type { KineticGuideModel } from '../kinetic/index.ts';
import type { Built, PartMeta, Parts, Spec, SpecPart } from '../types.ts';
import { SUPPORT, type Piece, type PinName, wireDiameter } from './pieces.ts';

export const START_NOTE =
  'Check lengths and polarity against your parts and start with a 100 mA bench limit.';
export const USB_BOARD_START_NOTE =
  'Check lengths and polarity against your parts before you plug the USB cable in.';
export const MOVING_START_NOTE =
  'Try each moving part by hand before you add power.';

/** Cover start line matching how the piece is powered or driven. */
export function startNoteFor(spec: Spec, movingCovered: boolean): string {
  if (movingCovered) return MOVING_START_NOTE;
  if (selfPoweredBoardName(spec)) return USB_BOARD_START_NOTE;
  return START_NOTE;
}

/** Replaces symbolic inequalities (>= / <=) with plain English ("at least" / "at most") for printed guides. */
export function plainCompareWords(text: string): string {
  return text.replace(/>=\s*/g, 'at least ').replace(/<=\s*/g, 'at most ');
}

/** Normalises guide text: plain comparisons, real motor tab names, uppercase ohm sign and component acronyms. */
export function plainGuideWording(text: string): string {
  return plainCompareWords(text)
    .replace(/\btab_a\b/gi, 'motor tab A')
    .replace(/\btab_b\b/gi, 'motor tab B')
    .replace(/(\d+(?:\.\d+)?)\s*ω\b/g, '$1Ω')
    .replace(/\bn20\b/g, 'N20')
    .replace(/\bcob\b/g, 'COB')
    .replace(/\bled\b/g, 'LED')
    .replace(/\bleds\b/g, 'LEDs')
    .replace(/\btr5\b/g, 'TR5')
    .replace(/\bptc\b/g, 'PTC')
    .replace(/\b1803bk\b/g, '1803BK')
    .replace(/splayed pedestal bearing legs?/gi, m => (/s$/i.test(m) ? 'stand legs' : 'stand leg'))
    .replace(/scalloped roof valence arch(es)?/gi, (_, plural: string | undefined) => (plural ? 'roof edge arches' : 'roof edge arch'))
    .replace(/canopy eave ring/gi, 'roof ring')
    .replace(/\bD-hub\b/g, 'D-hub')
    .replace(/\busb-c\b/g, 'USB-C');
}

/** Formats a wire name for a table link cell without breaking capitals or the Ω sign. */
export function formatWireLinkText(text: string): string {
  if (/^(Ground wire|Plus wire|Support post|Signal wire)$/.test(text)) {
    return text.charAt(0).toLowerCase() + text.slice(1);
  }
  return plainGuideWording(text);
}

const DIGIT_COLOURS = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'grey', 'white'] as const;
const DIGIT_HEX: Record<string, string> = {
  black: '#1f1e1c',
  brown: '#7c4a21',
  red: '#c62828',
  orange: '#e67e22',
  yellow: '#e0b822',
  green: '#2e7d32',
  blue: '#1e64b4',
  violet: '#7b3fa0',
  grey: '#7a7a7a',
  white: '#f2f0ea',
  gold: '#c59b27',
  silver: '#a8adb4',
};

export type ResistorBands = {
  ohms: number;
  bands: [string, string, string, string];
  hexes: [string, string, string, string];
  text: string;
};

/** Parses a resistor label like "10k", "47k", "330 ohm perch light", "1k PWM discharge pull-up", "12 ohm 2W motor limit" into 4-band (5% gold) IEC 60062 colours. */
export function resistorColourBands(label: string | undefined): ResistorBands | undefined {
  if (!label) return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM])?(?:\s*(?:Ω|ohms?)\b)?/i.exec(label.trim());
  if (!match) return undefined;
  const base = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  const mult = unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1;
  const ohms = base * mult;
  if (!Number.isFinite(ohms) || ohms < 1) return undefined;

  let mantissa = ohms;
  let exp = 0;
  while (mantissa >= 100) { mantissa /= 10; exp++; }
  while (mantissa < 10) { mantissa *= 10; exp--; }
  const rounded = Math.round(mantissa);
  const d1 = Math.floor(rounded / 10);
  const d2 = rounded % 10;
  if (d1 < 1 || d1 > 9 || d2 < 0 || d2 > 9) return undefined;

  const multColour = exp === -1 ? 'gold' : exp === -2 ? 'silver' : DIGIT_COLOURS[exp];
  if (!multColour) return undefined;
  const bands: [string, string, string, string] = [DIGIT_COLOURS[d1], DIGIT_COLOURS[d2], multColour, 'gold'];
  const hexes: [string, string, string, string] = [
    DIGIT_HEX[bands[0]], DIGIT_HEX[bands[1]], DIGIT_HEX[bands[2]], DIGIT_HEX[bands[3]],
  ];
  return { ohms, bands, hexes, text: bands.join(' - ') };
}

/** Formats a resistor value cleanly ("330Ω" -> "330 ohm", "10k" -> "10k"). */
export function formatResistorValue(label: string | undefined): string {
  if (!label) return '';
  const trimmed = label.trim();
  const omega = /^(\d+(?:\.\d+)?)\s*Ω$/i.exec(trimmed);
  if (omega) return `${omega[1]} ohm`;
  const plainNum = /^(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (plainNum) return `${plainNum[1]} ohm`;
  const withUnit = /^(\d+(?:\.\d+)?(?:\s*k)?)\s*(?:Ω|ohms?\b)/i.exec(trimmed);
  if (withUnit) return `${withUnit[1].replace(/\s+/g, '').toLowerCase()} ohm`;
  return trimmed.replace(/Ω/g, ' ohm');
}

/** Cleans up internal prefixes like "EXAMPLE C · " so the guide title is the circuit's own plain name. */
export function circuitTitle(spec: Spec): string {
  const raw = (spec.title ?? '').trim();
  if (!raw) return 'Circuit sculpture';
  const cleaned = raw
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/^EXAMPLE\s+[A-Z0-9]+\s*[·:\-—]\s*/i, '')
    .replace(/\s*[—\-]\s*terrace test$/i, '')
    .replace(/\s*\(voice-gadget core\)$/i, '')
    .trim();
  return cleaned || 'Circuit sculpture';
}

const cleanLibName = (meta: PartMeta | undefined, fallback: string): string => {
  const raw = meta?.name ?? fallback;
  return raw
    .replace(/^(kc|af|sf)-/i, '')
    .replace(/\b(DIN\d+|L[\d.]+mm|D[\d.]+mm|P[\d.]+mm|W[\d.]+mm)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
};

export const isResistorPart = (part: Pick<SpecPart, 'type'>) =>
  part.type === 'resistor' || part.type.startsWith('kc-r-axial-');
export const isTabbed18650Part = (part: Pick<SpecPart, 'type'>) =>
  part.type.startsWith('cell18650-') && part.type !== 'cell18650-bare';

/** Returns 4-band colour code ONLY for actual resistor parts (never boards like 1803BK or cells like 18650). */
export function resistorColourBandsForPart(part: Pick<SpecPart, 'type' | 'label'>): ResistorBands | undefined {
  return isResistorPart(part) ? resistorColourBands(part.label) : undefined;
}
const isPowerResistorPart = (part: SpecPart) => part.type === 'kc-r-axial-din0414-l11-9';
const isLedPart = (part: SpecPart) => part.type === 'led' || part.type.startsWith('kc-led-');
const isEcapPart = (part: SpecPart) => part.type === 'ecap' || part.type.startsWith('kc-cp-radial-');
const isCercPart = (part: SpecPart) => part.type === 'cerc' || part.type.startsWith('kc-c-');
const isDiodePart = (part: SpecPart) => part.type === 'diode' || part.type.startsWith('kc-d-');
const isTransistorPart = (part: SpecPart) => part.type === 'npn' || part.type.startsWith('kc-to-92');
const isMosfetPart = (part: SpecPart) => part.type.startsWith('kc-to-220');

function stripRedundantSuffix(text: string, suffixRe: RegExp): string {
  return text.replace(suffixRe, '').replace(/\s+/g, ' ').trim();
}

function basePartName(part: SpecPart, parts: Parts): string {
  const rawLabel = (part.label ?? '').trim();
  const labelIsId = rawLabel.toLowerCase() === part.id.toLowerCase() || /^[a-z]{1,3}\d+$/i.test(rawLabel);
  const usefulLabel = labelIsId ? '' : rawLabel;

  if (isPowerResistorPart(part)) {
    const valMatch = /^(\d+(?:\.\d+)?)\s*(?:Ω|ohms?)?(?:\s*(\d+)\s*W)?/i.exec(usefulLabel);
    if (valMatch) return `${valMatch[1]} ohm ${valMatch[2] ?? 2} W resistor`;
    return '12 ohm 2 W resistor';
  }
  if (isResistorPart(part)) {
    const val = formatResistorValue(usefulLabel);
    return val ? `${val} resistor` : 'resistor';
  }
  if (part.type === 'kc-led-d5-0mm-irblack' && /photo|light|sensor|tept/i.test(usefulLabel)) {
    return '5 mm light sensor';
  }
  if (isLedPart(part)) {
    const colour = /(red|green|blue|yellow|amber|orange|white|warm white)/i.exec(usefulLabel)?.[1]?.toLowerCase();
    if (part.type === 'kc-led-d10-0mm') return colour ? `10 mm ${colour} lamp LED` : '10 mm lamp LED';
    if (part.type === 'kc-led-d8-0mm') return colour ? `8 mm ${colour} lamp LED` : '8 mm lamp LED';
    return colour ? `${colour} LED` : 'LED';
  }
  if (isEcapPart(part)) {
    const cap = stripRedundantSuffix(usefulLabel.replace(/µ/g, 'u'), /\b(electrolytic\s+)?(capacitors?|caps?)\b/gi);
    return cap ? `${cap} capacitor` : 'electrolytic capacitor';
  }
  if (isCercPart(part)) {
    const cap = stripRedundantSuffix(usefulLabel.replace(/µ/g, 'u'), /\b(ceramic\s+)?(capacitors?|caps?)\b/gi);
    return cap ? `${cap} ceramic capacitor` : 'ceramic capacitor';
  }
  if (isDiodePart(part)) {
    const cleaned = stripRedundantSuffix(usefulLabel, /\bdiodes?\b/gi);
    return cleaned ? `${cleaned} diode` : 'diode';
  }
  if (isMosfetPart(part)) {
    if (/irlz44n|irl540n|mosfet/i.test(usefulLabel)) return 'IRLZ44N logic-level N-MOSFET';
    return 'TO-220 logic-level N-MOSFET';
  }
  if (isTransistorPart(part)) return 'NPN transistor';
  if (part.type === 'ne555') {
    return /tlc555|cmos|7555/i.test(usefulLabel) ? 'CMOS 555 timer chip (TLC555)' : '555 timer chip';
  }
  if (part.type === 'kc-dip-16-w7-62mm') {
    return /4017/i.test(usefulLabel) ? 'CD4017 counter chip' : '16-pin DIP chip';
  }
  if (part.type === 'af-5646-neopixel-5x5') return '5x5 NeoPixel RGB matrix';
  if ((part.type === 'kc-1x02-p2-54mm-vertical' || part.type === 'kc-phoenix-mkds-1-5-2-5') && /morse|key|hinge|anvil/i.test(usefulLabel)) {
    return 'brass Morse key terminal';
  }
  if (part.type === 'n20-gearmotor') return 'N20 gearmotor';
  if (part.type === 'pwm-speed-board-1803bk') return '1803BK speed board';
  if (part.type === 'af-711-dc-toy-motor') return '130 DC toy motor';
  if (part.type === 'af-1143-micro-servo') return 'metal-gear micro servo';
  if (part.type === 'power') {
    const v = /(\d+(?:\.\d+)?)\s*V/i.exec(usefulLabel)?.[1];
    return v ? `${v} V power input` : 'power input';
  }
  if (part.type === 'af-4090-usbc-breakout') return 'USB-C power socket';
  if (part.type === 'kc-batteryholder-18650' || part.type === 'holder-18650-open') return '18650 battery holder';
  if (part.type.startsWith('cell18650-') && part.type !== 'cell18650-bare') return '18650 tabbed cell';
  if (part.type === 'kc-keystone-2462-2xaa') return '2 x AA battery holder';
  if (part.type.startsWith('kc-keystone-10') || part.type === 'kc-keystone-500') return 'CR2032 coin cell holder';
  if (part.type === 'af-2465-powerboost-1000c' || part.type.includes('powerboost') || /powerboost/i.test(parts[part.type]?.name ?? '')) return 'PowerBoost 1000C';
  if (part.type === 'kc-ptc-0zre0025ff') return '250 mA resettable PTC fuse';
  if (part.type === 'kc-ptc-0zre0055ff') return '550 mA resettable PTC fuse';
  if (part.type.includes('polyfuse') || part.type.includes('ptc')) {
    const ma = /(\d+\s*mA)/i.exec(usefulLabel || parts[part.type]?.name || '')?.[1];
    return ma ? `${ma} polyfuse` : 'polyfuse';
  }
  if (part.type.includes('fuse')) return 'fuse holder';
  if (part.type === 'sf-sw-slide-spdt' || part.type.startsWith('kc-sw-slide')) return 'slide switch';
  if (part.type === 'button' || part.type.startsWith('kc-sw-push')) return 'push button';
  if (part.type === 'pot' || part.type.startsWith('kc-bourns')) {
    // The label says what the knob does ("50k speed knob", "100k dusk knob"): keep its value, drop the purpose word.
    const value = knobValue(usefulLabel);
    return value ? `${value} knob` : 'knob';
  }
  if (part.type === 'kc-1x03-p2-54mm-vertical') return '3-pin servo header';
  if (part.type === 'kc-1x02-p2-54mm-vertical') return '2-pin wire post header';
  if (part.type === 'pico' || part.type.startsWith('kc-pico')) return 'Raspberry Pi Pico';
  if (part.type === 'st7789') return 'ST7789 screen';
  if (part.type === 'tft28') return '2.8 inch screen';
  if (part.type === 'inmp441' || part.type === 'af-6049-i2s-mic') return 'microphone board';
  if (part.type === 'esp32c3supermini') return 'ESP32-C3 board';
  if (part.type === 'charger') return 'charger board';
  if (part.type === 'ky040') return 'rotary encoder';
  if (part.type === 'speaker' || part.type.includes('buzzer')) return 'buzzer';
  if (part.type === 'cell18650') return '18650 tabbed lithium cell';
  if (part.type.includes('oled')) return 'OLED screen';
  return cleanLibName(parts[part.type], part.type);
}

/** The ohms a knob carries, as printed on its label ("100k dusk knob" -> "100k"): the part column and the search agree. */
export function knobValue(label: string): string {
  return /(\d+(?:\.\d+)?)\s*([kKmM])?/.exec(label)?.[0]?.trim() ?? '';
}

/** Unique plain-English name for a part in `spec` (never returns internal IDs like u1, r1, rl, d1). */
export function plainPartName(spec: Spec, partId: string, parts: Parts): string {
  const part = spec.parts.find(p => p.id === partId);
  if (!part) return 'part';
  const base = basePartName(part, parts);
  const same = spec.parts.filter(p => basePartName(p, parts) === base);
  if (same.length <= 1) return base;
  const rank = same.findIndex(p => p.id === partId) + 1;
  return `${base} ${rank}`;
}

/** Compact plain label for map callouts (still zero internal IDs). */
export function shortPartName(spec: Spec, partId: string, parts: Parts): string {
  const part = spec.parts.find(p => p.id === partId);
  if (part && isResistorPart(part)) {
    const name = plainPartName(spec, partId, parts);
    const m = /^(\d+(?:\.\d+)?(?:k)?) ohm(?: \d+ W)? resistor( \d+)?$/.exec(name);
    if (m) return `${m[1]} ohm${m[2] ?? ''}`;
  }
  return plainPartName(spec, partId, parts)
    .replace('Raspberry Pi Pico', 'Pi Pico')
    .replace('555 timer chip', '555 chip')
    .replace('18650 battery holder', '18650 holder')
    .replace('1803BK speed board', '1803BK board')
    .replace('N20 gearmotor', 'N20 motor')
    .replace('electrolytic capacitor', 'capacitor')
    .replace('ceramic capacitor', 'ceramic cap')
    .replace('microphone board', 'mic board')
    .replace('USB-C power socket', 'USB-C socket')
    .replace('power input', 'power in')
    .replace(/\s*\([^)]*\)/g, '')
    .trim();
}

export const NE555_PIN_MAP: Readonly<Record<string, { num: number; short: string; full: string }>> = {
  Ground: { num: 1, short: 'pin 1', full: 'pin 1 (ground)' },
  Trigger: { num: 2, short: 'pin 2', full: 'pin 2 (trigger)' },
  Output: { num: 3, short: 'pin 3', full: 'pin 3 (output)' },
  Reset: { num: 4, short: 'pin 4', full: 'pin 4 (reset)' },
  'Control Voltage': { num: 5, short: 'pin 5', full: 'pin 5 (control)' },
  Threshold: { num: 6, short: 'pin 6', full: 'pin 6 (threshold)' },
  Discharge: { num: 7, short: 'pin 7', full: 'pin 7 (discharge)' },
  'Vcc Supply Voltage': { num: 8, short: 'pin 8', full: 'pin 8 (plus)' },
};

/** Plain beginner-friendly description of a pin (chip pins by number, LED long leg = plus, never "Pin 0" or "Vcc Supply Voltage"). */
export function plainPinName(part: SpecPart, pin: string, compact = false): string {
  if (part.type === 'ne555') {
    const info = NE555_PIN_MAP[pin];
    if (info) return compact ? info.short : info.full;
  }
  if (isResistorPart(part) || isCercPart(part)) return compact ? 'leg' : 'either leg';
  if (part.type === 'kc-led-d5-0mm-irblack' && /photo|light|sensor|tept/i.test(part.label ?? '')) {
    const isMinus = /^(cathode|k|1|-)$/i.test(pin.trim());
    return isMinus ? (compact ? 'collector' : 'collector leg (flat side)') : (compact ? 'emitter' : 'emitter leg (long)');
  }
  if (part.type === 'kc-dip-16-w7-62mm') {
    return `pin ${pin}`;
  }
  if (isLedPart(part)) {
    const isMinus = /^(cathode|k|1|-)$/i.test(pin.trim());
    if (compact) return isMinus ? 'short (-)' : 'long (+)';
    return isMinus ? 'short leg (-, flat side)' : 'long leg (+)';
  }
  if (isEcapPart(part)) {
    const isMinus = /^(-|minus|neg|2)$/i.test(pin.trim());
    if (compact) return isMinus ? 'short (-)' : 'long (+)';
    return isMinus ? 'short leg (-, striped side)' : 'long leg (+)';
  }
  if (isDiodePart(part)) {
    const isMinus = /^(cathode|k|1|-)$/i.test(pin.trim());
    return isMinus ? (compact ? 'band (-)' : 'banded end (-)') : (compact ? 'plain (+)' : 'plain end (+)');
  }
  if (isMosfetPart(part)) {
    const p = pin.trim().toUpperCase();
    if (p === '1' || p === 'G') return compact ? 'gate (1)' : 'left leg (gate, pin 1)';
    if (p === '2' || p === 'D') return compact ? 'drain (2)' : 'middle leg (drain, pin 2)';
    if (p === '3' || p === 'S') return compact ? 'source (3)' : 'right leg (source, pin 3)';
  }
  if (part.type === 'af-711-dc-toy-motor') {
    return pin === 'M1' ? (compact ? 'tab 1' : 'solder tab 1 (plus)') : (compact ? 'tab 2' : 'solder tab 2 (return)');
  }
  if (isTransistorPart(part)) {
    const p = pin.trim().toUpperCase();
    if (p === 'E' || p === '1') return compact ? 'emitter' : 'emitter leg';
    if (p === 'B' || p === '2') return compact ? 'base' : 'middle (base) leg';
    if (p === 'C' || p === '3') return compact ? 'collector' : 'collector leg';
  }
  if (part.type === 'power') {
    return /gnd|vss|0v|-/i.test(pin) ? (compact ? 'ground (-)' : 'ground (-)') : (compact ? 'plus (+)' : 'plus (+)');
  }
  if (part.type === 'button' || part.type.startsWith('kc-sw-push')) return compact ? 'leg' : 'switch leg';
  if (part.type === 'sf-sw-slide-spdt' || part.type.startsWith('kc-sw-slide')) {
    if (pin === '2' || /com|mid/i.test(pin)) return compact ? 'middle' : 'middle leg';
    return compact ? 'end leg' : 'end leg';
  }
  if (part.type.includes('fuse') || part.type.startsWith('kc-ptc-')) return 'leg';
  if (part.type === 'pot' || part.type.startsWith('kc-bourns')) {
    if (/wiper|2/i.test(pin)) return compact ? 'middle' : 'middle (wiper) leg';
    return compact ? 'end leg' : 'outer leg';
  }
  if (part.type === 'speaker' || part.type.includes('buzzer')) {
    if (/^(\+|1|pin1)$/i.test(pin)) return compact ? 'plus (+)' : 'plus (+) leg';
    return compact ? 'minus (-)' : 'minus (-) leg';
  }
  if (
    part.type === 'cell18650' ||
    part.type.startsWith('cell18650-') ||
    part.type === 'kc-batteryholder-18650' ||
    part.type === 'holder-18650-open' ||
    part.type.startsWith('kc-keystone-') ||
    part.type === 'kc-eagle-12bh611-gr'
  ) {
    if (isTabbed18650Part(part)) return pin === '+' ? (compact ? 'plus (+) tab' : 'plus (+) nickel tab') : (compact ? 'minus (-) tab' : 'minus (-) nickel tab');
    return pin === '+' ? 'plus (+)' : 'minus (-)';
  }
  if (part.type === 'n20-gearmotor') return pin === 'tab_a' ? 'tab A' : pin === 'tab_b' ? 'tab B' : pin;
  // PCB silkscreen names (Pico, ST7789, OLED, INMP441, Charger, USB-C)
  if (/^GND\d*$/i.test(pin) || /^G\d+$/i.test(pin)) return 'GND';
  if (pin === 'TFT_CS') return 'CS';
  if (pin === 'LITE') return compact ? 'LITE' : 'backlight (LITE)';
  if (pin === 'VIN') return compact ? 'VIN' : 'VIN (plus)';
  if (pin === '5.0V') return '+5 V';
  if (/^Pin\s+\d+$/i.test(pin)) return 'leg';
  return pin;
}

/** Formats one pin reference in plain English, e.g. "555 timer chip pin 7" or "the 10k resistor". */
export function plainPinPhrase(spec: Spec, ref: PinName, parts: Parts, includeNonPolarLeg = false): string {
  const part = spec.parts.find(p => p.id === ref.part);
  const name = plainPartName(spec, ref.part, parts);
  if (!part) return name;
  if (!includeNonPolarLeg && (isResistorPart(part) || isCercPart(part) || part.type.includes('fuse'))) {
    return `the ${name}`;
  }
  const pinWord = plainPinName(part, ref.pin, false);
  if (part.type === 'ne555') return `${name} ${pinWord}`;
  return `${name} ${pinWord}`;
}

/** Plain-English name for a net: "ground wire", "plus wire", or "wire from chip pin 7 to the 10k resistor". */
export function plainNetName(spec: Spec, built: Built, netName: string, parts: Parts, capitalized = false): string {
  const cap = (s: string) => (capitalized ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  if (netName === SUPPORT) return cap('support post');
  const builtNet = built.nets.find(n => n.name === netName);
  if (builtNet?.kind === 'gnd') return cap('ground wire');
  if (builtNet?.kind === 'pwr') return cap('plus wire');

  const specNet = spec.nets.find(n => n.name === netName);
  if (!specNet || specNet.pins.length === 0) return cap('signal wire');

  // Sort pins so chips and boards appear first ("wire from 555 timer chip pin 7 to the 10k resistor").
  const rankOf = (partId: string) => {
    const t = spec.parts.find(p => p.id === partId)?.type ?? '';
    if (t === 'ne555' || t.startsWith('kc-dip')) return 0;
    if (t === 'pico' || t.startsWith('kc-pico') || t === 'esp32c3supermini') return 1;
    if (t === 'st7789' || t === 'tft28' || t.includes('oled')) return 2;
    if (t === 'led' || t.startsWith('kc-led')) return 3;
    return 4;
  };
  const sorted = [...specNet.pins].sort((a, b) => rankOf(a[0]) - rankOf(b[0]));
  const phrases = sorted.map(([part, pin]) => plainPinPhrase(spec, { part, pin }, parts, false));
  const unique = [...new Set(phrases)];
  if (unique.length === 1) return cap(`wire to ${unique[0]}`);
  if (unique.length === 2) return cap(`wire from ${unique[0]} to ${unique[1]}`);
  return cap(`wire from ${unique[0]} to ${unique[1]} and ${unique.slice(2).join(', ')}`);
}

/** Short plain wire name for tables and templates (avoids overly long sentences in narrow columns). */
export function shortNetName(spec: Spec, built: Built, netName: string, parts: Parts): string {
  if (netName === SUPPORT) return 'Support post';
  const builtNet = built.nets.find(n => n.name === netName);
  if (builtNet?.kind === 'gnd') return 'Ground wire';
  if (builtNet?.kind === 'pwr') return 'Plus wire';
  const specNet = spec.nets.find(n => n.name === netName);
  if (!specNet || specNet.pins.length === 0) return 'Signal wire';
  const rankOf = (partId: string) => {
    const t = spec.parts.find(p => p.id === partId)?.type ?? '';
    if (t === 'ne555' || t.startsWith('kc-dip')) return 0;
    if (t === 'pico' || t.startsWith('kc-pico') || t === 'esp32c3supermini') return 1;
    return 2;
  };
  const sorted = [...specNet.pins].sort((a, b) => rankOf(a[0]) - rankOf(b[0]));
  const labelOf = ([partId, pin]: [string, string]) => {
    const p = spec.parts.find(x => x.id === partId);
    const n = shortPartName(spec, partId, parts);
    if (!p) return n;
    if (p.type === 'ne555') return `${n} ${plainPinName(p, pin, true)}`;
    if (isResistorPart(p) || isCercPart(p)) return n;
    return `${n} ${plainPinName(p, pin, true)}`;
  };
  if (sorted.length === 2) return `${labelOf(sorted[0])} to ${labelOf(sorted[1])}`;
  return `${labelOf(sorted[0])} to ${labelOf(sorted[1])} (+${sorted.length - 2})`;
}

/** Replaces internal stand-in notes like "Procedural power terminal stub" with plain advice. */
export function plainStandInNote(spec: Spec, part: SpecPart, parts: Parts): string | undefined {
  const meta = parts[part.type];
  if (!meta?.gap) return undefined;
  const name = plainPartName(spec, part.id, parts);
  if (part.type === 'power') {
    return `There is no physical plug in this layout for the power input: leave the plus and ground ends open for your bench supply clips, or wire a USB-C breakout with a ${fastFusePhrase(spec)}.`;
  }
  return `The 3D shape of the ${name} is a stand-in, not an exact factory model. Check its size and legs against the part in your hand before soldering.`;
}

/** Translates any raw engine fault/problem sentence so no internal IDs or net codes leak into the printed guide. */
export function plainProblemText(spec: Spec, built: Built, text: string, parts: Parts): string {
  let out = text;
  // Replace part IDs like "u1 (label)" or standalone "u1"
  for (const part of spec.parts) {
    const plain = plainPartName(spec, part.id, parts);
    const esc = part.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\b${esc}\\s*\\([^)]*\\)`, 'g'), plain);
    out = out.replace(new RegExp(`\\b${esc}\\b`, 'g'), plain);
  }
  for (const net of built.nets) {
    const plain = plainNetName(spec, built, net.name, parts, false);
    const esc = net.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\bthe ${esc} wire\\b`, 'gi'), `the ${plain}`);
    out = out.replace(new RegExp(`\\b${esc} solder joint\\b`, 'gi'), `${plain} solder joint`);
    out = out.replace(new RegExp(`\\b${esc}\\b`, 'g'), plain);
  }
  return out;
}

export type ShoppingItem = {
  qty: number;
  name: string;
  detail: string;
  bands?: ResistorBands;
};

/** Shop-floor grouping name so identical resistors/diodes with different role captions combine cleanly. */
function shopItemKeyAndName(part: SpecPart, parts: Parts): { key: string; name: string } {
  if (isPowerResistorPart(part)) {
    const name = basePartName(part, parts);
    return { key: `pwr-r|${name.toLowerCase()}`, name };
  }
  if (isResistorPart(part)) {
    const valMatch = /^(\d+(?:\.\d+)?)\s*([kKmM])?(?:\s*(?:Ω|ohms?))?/i.exec((part.label ?? '').trim());
    if (valMatch) {
      const val = valMatch[2] ? `${valMatch[1]}${valMatch[2].toLowerCase()}` : `${valMatch[1]} ohm`;
      return { key: `r|${val}`, name: `${val} resistor` };
    }
  }
  if (isDiodePart(part)) {
    const code = /\b(1N\d+[A-Z]?)\b/i.exec(part.label ?? '')?.[1]?.toUpperCase();
    if (code) return { key: `d|${code}`, name: `${code} diode` };
  }
  if (isCercPart(part)) {
    const cap = /\b(\d+(?:\.\d+)?\s*[pnuµ]F)\b/i.exec(part.label ?? '')?.[1]?.replace(/µ/g, 'u');
    if (cap) return { key: `c|${cap.toLowerCase()}`, name: `${cap} ceramic capacitor` };
  }
  if (part.type.startsWith('led-filament-')) {
    const size = /^Light stick ([\d.]+) mm$/.exec(parts[part.type]?.name ?? '')?.[1];
    if (size) return { key: `fil|${size}`, name: `${size} mm 3 V COB LED filament stick` };
  }
  const name = basePartName(part, parts);
  return { key: `${part.type}|${name.toLowerCase()}`, name };
}

/** The LEDs and parts mounted on moving bodies, as spec-like parts so the shopping list counts every one. */
function mountedMovingParts(built: Built): SpecPart[] {
  const bodies = built.kinetic?.restPose.movingBodies ?? [];
  const items = [
    ...bodies.flatMap(body => (body.mountedLeds ?? []).map(led => ({ type: led.partType ?? 'led', label: led.label }))),
    ...bodies.flatMap(body => (body.mountedParts ?? []).map(part => ({ type: part.partType, label: part.label }))),
  ];
  return items.map((item, i) => ({
    id: `moving-${item.type}-${i + 1}`,
    type: item.type,
    pos: [0, 0, 0],
    ...(item.label ? { label: item.label.replace(/,?\s*\d+ mA ceiling|\s*3 V COB/, '').trim() } : {}),
  }));
}
/** Builds a beginner-friendly "What to buy" shopping list in plain shop words (no repeated words, includes moving wires & drive hardware). */
export function shoppingList(
  spec: Spec,
  built: Built,
  pieces: Piece[],
  parts: Parts,
  kineticGuide?: KineticGuideModel,
): ShoppingItem[] {
  const bareCircuit = pieces.filter(p => !p.insulated);
  const sleevedCircuit = pieces.filter(p => p.insulated);
  const items: ShoppingItem[] = [];

  // Group bare brass wire by diameter (circuit + kinetic moving pieces together!)
  const brassByDia = new Map<string, { dia: number; totalMm: number; count: number }>();
  const addBrass = (dia: number, lenMm: number) => {
    const k = dia.toFixed(1);
    const prev = brassByDia.get(k);
    if (prev) { prev.totalMm += lenMm; prev.count++; }
    else brassByDia.set(k, { dia, totalMm: lenMm, count: 1 });
  };
  for (const p of bareCircuit) addBrass(wireDiameter(spec), p.cutLength);
  for (const kp of kineticGuide?.pieces ?? []) addBrass(kp.wireDiameterMm, kp.cutLengthMm);
  if (brassByDia.size === 0) addBrass(wireDiameter(spec), 0);

  for (const { dia, totalMm, count } of [...brassByDia.values()].sort((a, b) => a.dia - b.dia)) {
    const spareMm = Math.max(totalMm * 1.25, totalMm + 150);
    items.push({
      qty: 1,
      name: `${dia.toFixed(1)} mm half-hard brass wire`,
      detail: `${(totalMm / 1000).toFixed(2)} m for ${count} pieces — buy at least ${(Math.ceil(spareMm / 100) / 10).toFixed(1)} m with spare`,
    });
  }

  if (sleevedCircuit.length > 0) {
    const sleevedMm = sleevedCircuit.reduce((s, p) => s + p.cutLength, 0);
    const spareMm = Math.max(sleevedMm * 1.25, sleevedMm + 100);
    items.push({
      qty: 1,
      name: '24 AWG insulated hookup wire + heat-shrink',
      detail: `${(sleevedMm / 1000).toFixed(2)} m for ${sleevedCircuit.length} sleeved power/motor runs (buy ${(Math.ceil(spareMm / 100) / 10).toFixed(1)} m — motor power never runs on bare brass)`,
    });
  }

  // Group physical parts by shop item key — skip procedural "power" stand-in (covered in power item below).
  // Parts mounted on a moving body (blade lights, seat lights, seat resistors) ride on the sculpture too, so they are bought.
  const groups = new Map<string, { qty: number; name: string; part: SpecPart }>();
  for (const part of [...spec.parts, ...mountedMovingParts(built)]) {
    if (part.type === 'power') continue;
    const { key, name } = shopItemKeyAndName(part, parts);
    const existing = groups.get(key);
    if (existing) existing.qty++;
    else groups.set(key, { qty: 1, name, part });
  }

  const fastFuse = fastFusePhrase(spec);
  const fastFuseMa = pieceFastFuseMa(spec);
  const drive = built.kinetic?.drive;
  const hasN20InSpec = spec.parts.some(p => p.type === 'n20-gearmotor');
  const has1803InSpec = spec.parts.some(p => p.type === 'pwm-speed-board-1803bk');

  for (const { qty, name: rawName, part } of groups.values()) {
    let name = rawName;
    let detail = '';
    let bands: ResistorBands | undefined;
    if (isPowerResistorPart(part)) {
      bands = resistorColourBandsForPart(part);
      detail = bands
        ? `2 W axial wirewound or metal-oxide — bands: ${bands.text} (gets hot on stall, stands raised at least 8 mm)`
        : '2 W axial wirewound or metal-oxide (gets hot on stall, stands raised at least 8 mm)';
    } else if (isResistorPart(part)) {
      bands = resistorColourBandsForPart(part);
      detail = bands ? `1/4 W axial carbon-film — bands: ${bands.text}` : '1/4 W axial carbon-film resistor';
    } else if (part.type === 'n20-gearmotor') {
      const ratio = drive?.gearRatioName ?? /\b(\d+:\d+)\b/.exec(part.label ?? '')?.[1] ?? 'LP 6V';
      const pololu = drive?.pololuItemNumber ?? /(#\d+)/.exec(part.label ?? '')?.[1] ?? '';
      const gbLen = drive?.gearboxLengthMm ?? 9;
      name = pololu ? `N20 micro metal gearmotor (${ratio}, Pololu ${pololu})` : `N20 micro metal gearmotor (${ratio})`;
      detail = `Search "Pololu ${pololu || 'N20'} ${ratio} LP 6V micro metal gearmotor" — 12 x 10 mm body, 3.0 mm D-shaft, ${gbLen} mm gearbox. Motor tab A and motor tab B have no polarity (swap to reverse).`;
    } else if (part.type === 'pwm-speed-board-1803bk') {
      name = '1803BK DC motor PWM speed board';
      detail = 'Search "1803BK 1.8V-15V 2A DC motor PWM speed controller" (32 x 32 mm, runs from 2.2 V) — stand on 1.0 mm wire legs with at least 2 mm free under the pins; check labels printed under your board.';
    } else if (part.type === 'kc-led-d5-0mm-irblack' && /photo|light|sensor|tept/i.test(part.label ?? '')) {
      detail = '5 mm 2-pin NPN phototransistor (search "TEPT5600" or "L-53P3C") — flat side is collector, long leg is emitter';
    } else if (part.type === 'kc-dip-16-w7-62mm') {
      detail = /4017/i.test(part.label ?? '')
        ? 'CD4017BE CMOS decade counter (search "CD4017BE DIP-16")'
        : '16-pin DIP through-hole IC';
    } else if (part.type === 'af-5646-neopixel-5x5') {
      detail = 'Adafruit 5646 5x5 WS2812 RGB matrix (bare board — solder wires into plated holes)';
    } else if ((part.type === 'kc-1x02-p2-54mm-vertical' || part.type === 'kc-phoenix-mkds-1-5-2-5') && /morse|key|hinge|anvil/i.test(part.label ?? '')) {
      detail = '5.08 mm 2-pin screw terminal holding the springy brass wire Morse key (clamp a 35 mm brass paddle arm into pin 1 hovering 2 mm over a short brass anvil loop in pin 2)';
    } else if (isLedPart(part)) {
      detail = part.type === 'kc-led-d10-0mm'
        ? '10 mm diffused lamp LED — long leg is plus (+), flat side is minus (-)'
        : part.type === 'kc-led-d8-0mm'
          ? '8 mm diffused lamp LED — long leg is plus (+), flat side is minus (-)'
          : '5 mm through-hole LED — long leg is plus (+), flat rim is minus (-)';
    } else if (isEcapPart(part)) {
      detail = 'radial electrolytic capacitor — long leg is plus (+), stripe marks minus (-)';
    } else if (isCercPart(part)) {
      detail = 'radial ceramic disc capacitor, 50 V, non-polar';
    } else if (isDiodePart(part)) {
      detail = /1N4007/i.test(name)
        ? 'DO-41 1 A rectifier diode (search "1N4007 DO-41") — silver band is minus/cathode'
        : 'DO-35 fast signal diode (search "1N4148 DO-35") — black band is minus/cathode';
    } else if (isMosfetPart(part)) {
      detail = 'TO-220 logic-level N-MOSFET (search "IRLZ44N" or "IRL540N"; hobby-kit substitute: PN2222A + 470 ohm base resistor)';
    } else if (part.type === 'ne555') {
      detail = /tlc555|cmos|7555/i.test(part.label ?? '')
        ? 'TLC555 or ICM7555 CMOS DIP-8 chip (search "TLC555 DIP-8"; runs from 2 V)'
        : 'NE555 or TLC555 DIP-8 timer chip (search "NE555P DIP-8")';
    } else if (isTransistorPart(part)) {
      detail = 'TO-92 general-purpose NPN transistor (search "2N2222A TO-92" or "BC547") — spread legs gently';
    } else if (part.type === 'af-711-dc-toy-motor') {
      detail = 'Bare 130-size 3 V brushed DC motor (search "Adafruit 711" or "FA-130RA 3V motor", 2.0 mm shaft)';
    } else if (part.type === 'af-1143-micro-servo') {
      detail = 'MG90S-class metal-gear micro servo (search "Adafruit 1143" or "MG90S micro servo") with plastic horn and center screw';
    } else if (part.type === 'af-4090-usbc-breakout') {
      detail = '5 V USB-C breakout with 5.1k CC pulldowns (search "Adafruit 4090 USB-C breakout")';
    } else if (part.type === 'kc-batteryholder-18650' || part.type === 'holder-18650-open') {
      detail = '18650 single-cell holder + one branded 18650 cell (fit last, after meter check)';
    } else if (isTabbed18650Part(part)) {
      detail = 'Search "18650 2500 mAh lithium cell with spot-welded solder tabs" + heat-shrink sleeve on plus lead (sits in the brass cradle with hot-glue dots on the wrap — solder on the nickel tabs only, never heat the steel can)';
    } else if (part.type === 'kc-keystone-2462-2xaa') {
      detail = 'Keystone 2462 2 x AA holder + two AA alkaline cells (3 V)';
    } else if (part.type.startsWith('kc-keystone-10') || part.type === 'kc-keystone-500') {
      detail = '20 mm coin cell holder + one CR2032 3 V coin cell (keep away from children)';
    } else if (part.type === 'af-2465-powerboost-1000c') {
      detail = 'Search "Adafruit 2465 PowerBoost 1000C" load-share Li-ion charger and 5 V boost board';
    } else if (part.type === 'kc-ptc-0zre0025ff') {
      detail = 'Search "Bel Fuse 0ZRE0025FF" 250 mA radial resettable PTC polyfuse';
    } else if (part.type === 'kc-ptc-0zre0055ff') {
      detail = 'Search "Bel Fuse 0ZRE0055FF" 550 mA radial resettable PTC polyfuse';
    } else if (part.type === 'sf-sw-slide-spdt' || part.type.startsWith('kc-sw-slide')) {
      detail = `SPDT 2.54 mm breadboard slide switch rated at least ${SLIDE_SWITCH_RATING_MA} mA (search "SS-12D00" or "SPDT 2.54 mm slide switch ${SLIDE_SWITCH_RATING_MA} mA")`;
    } else if (part.type === 'pot' || part.type.startsWith('kc-bourns')) {
      // The ticked value is the circuit's own: the search asks for the same ohms as the part column.
      const value = knobValue(part.label ?? '');
      detail = value
        ? `Search "${value} linear rotary potentiometer 2.54 mm" (or Bourns 3386W trimmer with knob)`
        : 'Search "linear rotary potentiometer 2.54 mm" (or Bourns 3386W trimmer with knob)';
    } else if (part.type === 'button' || part.type.startsWith('kc-sw-push')) {
      detail = 'Search "6x6 mm tactile push button switch through-hole"';
    } else if (part.type === 'pico' || part.type.startsWith('kc-pico')) {
      detail = 'Search "Raspberry Pi Pico RP2040" (or Pico 2 W) microcontroller board (2.54 mm edge pads)';
    } else if (part.type === 'kc-1x03-p2-54mm-vertical' || part.type === 'kc-1x02-p2-54mm-vertical') {
      detail = 'Search "2.54 mm breakaway male pin header strip" (snap to length)';
    } else if (part.type.includes('fuse')) {
      detail = `Search "Littelfuse TR5 560 fuse holder" + "${fastFuseMa} mA fast TR5 fuse" (Littelfuse TR5 micro-fuse holder + ${fastFuse})`;
    } else if (part.type === 'cell18650') {
      detail = `Requires a factory-tabbed 18650 cell in a brass cradle (or real holder), ${fastFuse}, and protection circuit (never heat the bare can)`;
    } else if (part.type === 'st7789' || part.type === 'tft28' || part.type.includes('oled')) {
      detail = part.header_pins
        ? `Search "${name}" SPI/I2C display breakout module with 2.54 mm male pin headers soldered in`
        : parts[part.type]?.exit_style === 'vertical'
          ? `Search "${name}" SPI/I2C display bare board — solder wires directly into the plated holes`
          : `Search "${name}" SPI/I2C display breakout module`;
    } else if (part.type === 'inmp441' || part.type === 'af-6049-i2s-mic') {
      detail = 'Search "INMP441 I2S MEMS microphone breakout"';
    } else if (part.type === 'speaker' || part.type.includes('buzzer')) {
      detail = 'Search "5 V passive piezo buzzer through-hole"';
    } else if (part.type === 'ky040' || part.type === 'mb-rotary-ec11e') {
      detail = 'Search "EC11 rotary encoder with push switch" (through-hole)';
    } else if (part.type === 'charger') {
      detail = 'Search "USB-C Li-ion charger breakout with protection"';
    } else if (part.type === 'esp32c3supermini') {
      detail = 'Search "ESP32-C3 SuperMini USB-C board"';
    } else if (part.type === 'kc-ldr-5mm') {
      detail = 'Search "GL5528 5 mm photoresistor LDR" (through-hole light-dependent resistor)';
    } else if (part.type === 'kc-ds18b20') {
      detail = 'Search "DS18B20 TO-92 1-Wire temperature sensor"';
    } else if (part.type === 'kc-ntc-thermistor') {
      detail = 'Search "10k NTC thermistor radial through-hole"';
    } else if (part.type.startsWith('kc-phoenix-')) {
      detail = 'Search "5.08 mm 2-pin PCB screw terminal block"';
    } else if (part.type.startsWith('led-filament-')) {
      detail = `Search "3 V COB LED filament stick ${part.label ?? parts[part.type]?.name?.replace(/^Light stick /, '') ?? ''}"`.trim();
    } else if (parts[part.type]?.exit_style === 'vertical') {
      const searchName = cleanLibName(parts[part.type], name);
      detail = part.header_pins
        ? `Search "${searchName}" breakout board with 2.54 mm male pin headers soldered in`
        : `Search "${searchName}" bare board — solder wires directly into the plated holes`;
    } else {
      const searchName = cleanLibName(parts[part.type], name);
      detail = `Search "${searchName}" (through-hole)`;
    }
    items.push({ qty, name: plainGuideWording(name), detail: plainGuideWording(detail), bands });
  }

  // Add moving-sculpture drive hardware (skipping N20 motor and 1803BK board when already listed from spec.parts!)
  for (const hw of kineticGuide?.hardwareItems ?? []) {
    if (hasN20InSpec && /\bN20\b/i.test(hw.name) && /gearmotor|motor/i.test(hw.name)) continue;
    if (has1803InSpec && /\b1803BK\b/i.test(hw.name)) continue;
    items.push({ qty: hw.qty, name: plainGuideWording(hw.name), detail: plainGuideWording(hw.detail) });
  }

  // Note self-powered USB cable or bench supply guidance.
  const selfNote = selfPoweredBoardNote(spec);
  if (selfNote) {
    items.push({
      qty: 1,
      name: 'USB cable for the board',
      detail: `${selfNote} — no extra power socket or on/off switch needed`,
    });
  }
  const hasPowerWarnings = powerWarnings(spec, built).length > 0;
  if (hasPowerWarnings) {
    items.push({
      qty: 1,
      name: `Current-limited bench supply (or USB-C breakout + ${fastFuse})`,
      detail: 'Set limit to 100 mA — never plug bare unlimited brass straight into a 3 A USB charger',
    });
  }
  return items;
}

/** Supply voltage inferred from the circuit spec, or undefined when not specified. */
export function supplyVoltsOf(spec: Spec): number | undefined {
  const connectors = spec.parts.filter(part => part.type === 'power' || part.type === 'af-4090-usbc-breakout').map(part => part.id);
  const texts = [
    ...spec.parts.filter(part => connectors.includes(part.id)).map(part => part.label ?? ''),
    ...spec.nets.flatMap(net => net.pins.filter(([part]) => connectors.includes(part)).map(([, pin]) => pin)),
  ];
  if (spec.parts.some(p => p.type === 'af-4090-usbc-breakout' || p.type === 'af-2465-powerboost-1000c')) return 5;
  if (spec.parts.some(p => p.type === 'cell18650' || p.type.startsWith('cell18650-') || p.type === 'kc-batteryholder-18650' || p.type === 'holder-18650-open')) return 3.7;
  if (spec.parts.some(p => p.type === 'kc-keystone-2462-2xaa' || p.type.startsWith('kc-keystone-10') || p.type === 'kc-keystone-500')) return 3;
  const volts = new Set(texts.flatMap(text => {
    const found = /(\d+(?:\.\d+)?)\s*V\b/i.exec(text);
    return found ? [Number(found[1])] : [];
  }));
  if (volts.size === 1) return [...volts][0];
  if (spec.parts.some(p => p.type === 'pico' || p.type.startsWith('kc-pico'))) return 5;
  return undefined;
}

/** Power checklist instructions drawn from docs/POWER.md, tailored to this circuit. */
export function safePowerInstructions(spec: Spec, built: Built): string[] {
  const volts = supplyVoltsOf(spec);
  const fastFuse = fastFusePhrase(spec);
  const ptcPart = spec.parts.find(p => ptcRatingMa(p) !== null);
  const ptcMa = ptcPart ? ptcRatingMa(ptcPart) : null;
  const hasBareCell = spec.parts.some(p => p.type === 'cell18650' || p.type === 'cell18650-bare');
  const hasTabbedCell = spec.parts.some(isTabbed18650Part);
  const hasHolder18650 = spec.parts.some(p => p.type === 'kc-batteryholder-18650' || p.type === 'holder-18650-open');
  const hasCoin = spec.parts.some(p => p.type.startsWith('kc-keystone-10') || p.type === 'kc-keystone-500');
  const hasAA = spec.parts.some(p => p.type === 'kc-keystone-2462-2xaa');
  const hasUsbc = spec.parts.some(p => p.type === 'af-4090-usbc-breakout');
  const hasFastFuse = spec.parts.some(p => p.type.startsWith('kc-fuseholder-'));
  const hasFuse = hasFastFuse || ptcMa !== null;
  const hasPico = spec.parts.some(p => p.type === 'pico' || p.type.startsWith('kc-pico'));
  const selfBoard = selfPoweredBoardName(spec);
  const selfNote = selfPoweredBoardNote(spec);
  const hasLimiter = powerWarnings(spec, built).length === 0;
  if (selfBoard && !hasFuse && !hasBareCell && !hasTabbedCell && !hasHolder18650 && !hasCoin && !hasAA && !hasUsbc) {
    return [
      'Keep the USB cable unplugged until the continuity check passes.',
      `${selfNote}. Plug a USB cable into the ${selfBoard} only after the continuity check passes, and unplug at once if anything gets warm.`,
      'Work on a non-conductive surface with no rings or loose tools nearby, and unplug the USB cable at once if anything gets warm.',
    ];
  }
  const lines: string[] = [
    'Keep the power switch OFF, the fuse pulled, and every USB cable or bench supply off the bench until the continuity check between plus and ground passes.',
  ];
  if (hasBareCell) {
    lines.push(`A bare lithium 18650 cell can start a fire if shorted on bare brass. Use a factory-tabbed 18650 cell in its brass cradle (or a real cell holder) with a ${fastFuse} first on plus and a protection circuit — never solder on the bare steel can.`);
  } else if (hasTabbedCell) {
    const ptcNote = ptcMa ? ` and the ${ptcMa} mA resettable PTC polyfuse` : '';
    lines.push(`Use ONLY a tabbed cell (18650 with factory spot-welded nickel tabs) seated in its brass cradle with small hot-glue dots on the middle of the wrap. Solder ONLY on the factory spot-welded nickel tabs (1–2 s touch, no heat on the metal can), keep the sleeved plus lead through the ${fastFuse} right at the + tab${ptcNote}, and check for shorts before switching on.`);
  } else if (hasHolder18650) {
    lines.push(`Check that the wires before the ${fastFuse} and output fuse are sleeved, confirm no short between plus and ground, then fit one new branded 18650 cell last. Recharge through the charger board USB port.`);
  } else if (hasCoin) {
    lines.push('Fit one CR2032 3 V coin cell last with + facing up. Keep coin cells out of reach of children.');
  } else if (hasAA) {
    lines.push(`Fit two AA alkaline cells (3 V) last after the continuity check passes, with the ${fastFuse} installed in its holder.`);
  } else if (hasUsbc && hasFuse) {
    lines.push(`Fit the ${fastFuse} in the fuse holder first, confirm no short with a meter, then plug the USB-C socket into any 5 V USB port or adapter.`);
  } else if (hasUsbc && !hasLimiter) {
    lines.push(`There is no fuse between this USB-C socket and the bare brass. Check for shorts with a meter first, then plug into a computer USB port (500 mA limit) or a 5 V bench supply set to 100 mA — never a high-current phone charger without fitting a ${fastFuse} first.`);
  } else if (selfNote) {
    lines.push(`${selfNote}. Plug in USB only after the continuity check passes, and unplug at once if anything gets warm.`);
  } else if (hasFuse) {
    lines.push(
      volts
        ? `Fit the ${fastFuse} first, check polarity and continuity, then connect ${volts} V power to the power socket.`
        : `Fit the ${fastFuse} first, check polarity and continuity, then connect power to the power socket.`,
    );
  } else if (hasLimiter) {
    lines.push(
      volts
        ? `Start with a 100 mA current-limited bench supply at ${volts} V (or a computer USB port if this board takes USB) and verify every resistor value and polarity before powering.`
        : 'Start with a 100 mA current-limited bench supply and verify every resistor value and polarity before powering.',
    );
  } else {
    lines.push(
      volts
        ? `Bare brass carries no fuse here. Check for shorts first, then power from a bench supply set to ${volts} V with a 100 mA limit — never a phone charger or bare battery.`
        : 'Bare brass carries no fuse here. Check for shorts first, then power from a bench supply with a 100 mA limit — never a phone charger or bare battery.',
    );
  }
  if (hasPico && spec.parts.some(p => p.type === 'power' || p.type === 'charger')) {
    lines.push('Never plug USB into the Raspberry Pi Pico while an external supply is connected unless a blocking diode separates them.');
  }
  lines.push('Work on a non-conductive surface with no rings or loose tools nearby. Connect ground first, then plus, and disconnect at once if anything gets warm or the supply hits its current limit.');
  return lines;
}
