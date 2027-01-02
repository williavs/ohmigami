// What each still circuit shows as the seconds since switch-on pass. Pure: no three.js, no DOM.
// One small function per behaviour, chosen by the circuit slug; every other circuit gets the generic show.
import type { Spec } from '../types.ts';
import { isLampType, isTimerType, offReason, poweredParts, type PoweredParts, type Rendered } from './still-supply.ts';

export type ShowFrame = {
  /** Brightness 0..1 per lamp part id. */
  brightness: Record<string, number>;
  /** 5x5 matrix pixels, row 0 at the top, 25 colours 0xRRGGBB. */
  pixels?: number[];
  /** Screen text, lines joined by "\n". */
  screen?: string;
  /** Buzzer tone in Hz; 0 is silent. */
  tone: number;
};

/** What the wires allow to light or sound, and the reason when nothing can. */
export type ShowBase = PoweredParts & { off?: string };

/** The circuits that have their own show, by slug. */
export type ShowParts = {
  at(timeSec: number): ShowFrame;
  /** The steady picture used with reduced motion. */
  steady(): ShowFrame;
};

const lampColours: Record<string, number> = {
  red: 0xe8101c,
  orange: 0xf06a10,
  yellow: 0xf0c814,
  green: 0x18a838,
  blue: 0x1c50e8,
  white: 0xf0f0ea,
  'warm-white': 0xffd27d,
};

/** The colour written in a part label such as "LED green". */
function labelColour(label: string | undefined): number | undefined {
  const match = /^LED ([\w-]+)/.exec(label ?? '');
  return match ? lampColours[match[1]] : undefined;
}

function emptyFrame(lamps: readonly string[]): ShowFrame {
  const brightness: Record<string, number> = {};
  for (const id of lamps) brightness[id] = 0;
  return { brightness, tone: 0 };
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smooth = (value: number) => { const t = clamp01(value); return t * t * (3 - 2 * t); };

/** Linear fade in, hold, then out, starting at `start` and lasting `duration` seconds. */
function pulse(timeSec: number, start: number, duration: number, fade = 0.03): number {
  const local = timeSec - start;
  if (local < 0 || local > duration) return 0;
  return Math.min(smooth(local / fade), smooth((duration - local) / fade));
}

const byColour = (spec: Spec, colour: string) =>
  spec.parts.find(part => isLampType(part.type) && labelColour(part.label) === lampColours[colour])?.id;

// --- light theremin: slow pitch sweep, the buzzer plays it ---
function lightTheremin(base: ShowBase): ShowParts {
  const [buzzer] = base.buzzers;
  const sweep = (timeSec: number) => 220 * 2 ** (Math.sin(timeSec * 1.3) * 0.75);
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    out.tone = buzzer && !steady ? sweep(timeSec) * pulse(timeSec, 0, 1e9, 0.05) : buzzer && steady ? 330 : 0;
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- reaction game: "WAIT", green lamp, then a time in ms with a short beep ---
function reactionGame(spec: Spec, base: ShowBase): ShowParts {
  const lamp = byColour(spec, 'green') ?? base.lamps[0];
  const period = 4.4;
  const wait = 1.6;
  const ready = 2.4;
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    const local = timeSec % period;
    if (steady) {
      out.brightness[lamp] = 1;
      out.screen = '142 ms';
      return out;
    }
    if (local < wait) {
      out.screen = 'WAIT';
    } else if (local < ready) {
      out.screen = 'GO';
      out.brightness[lamp] = 1;
    } else {
      const ms = 120 + Math.round(60 * (0.5 + 0.5 * Math.sin(Math.floor(timeSec / period) * 2.1)));
      out.screen = `${ms} ms`;
      out.tone = local < ready + 0.15 ? 880 : 0;
    }
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- electronic dice: a roll that slows down and settles on 1 to 6, then rolls again ---
function electronicDice(spec: Spec, base: ShowBase): ShowParts {
  // The seven LEDs stand in a row: a throw of N lights the first N from the left.
  const leftOf = (id: string) => spec.parts.find(part => part.id === id)?.pos?.[0] ?? 0;
  const row = [...base.lamps].sort((first, second) => leftOf(first) - leftOf(second));
  const rollTime = 2.6, holdTime = 1.6, period = rollTime + holdTime;
  const countAt = (timeSec: number) => {
    const throwNumber = Math.floor(timeSec / period);
    const rolled = (timeSec % period) / rollTime;
    if (rolled >= 1) return 1 + ((throwNumber * 5 + 2) % 6);
    // Quick at first, then slower and slower. All seven LEDs take part while it rolls.
    return 1 + ((Math.floor((1 - (1 - rolled) ** 2) * 14) + throwNumber) % 7);
  };
  const frame = (timeSec: number): ShowFrame => {
    const out = emptyFrame(base.lamps);
    for (const id of row.slice(0, countAt(timeSec))) out.brightness[id] = 1;
    return out;
  };
  return { at: frame, steady: () => frame(rollTime) };
}

// --- RGB mood lamp: the three LEDs fade against each other ---
function moodLamp(spec: Spec, base: ShowBase): ShowParts {
  const channels = ['red', 'green', 'blue'].map(colour => byColour(spec, colour)).filter((id): id is string => Boolean(id));
  const others = base.lamps.filter(id => !channels.includes(id));
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    channels.forEach((id, index) => {
      const phase = steady ? index * 2.1 : timeSec * 0.5 + index * 2.094;
      out.brightness[id] = 0.5 + 0.5 * Math.sin(phase);
    });
    for (const id of others) out.brightness[id] = 1;
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- flicker candle: uneven flame, the same every time ---
function flameLevel(timeSec: number): number {
  const slow = 0.5 + 0.5 * Math.sin(timeSec * 2.3) * Math.sin(timeSec * 0.71 + 1.3);
  const fast = Math.sin(timeSec * 9.1 + 2 * Math.sin(timeSec * 1.7)) + 0.6 * Math.sin(timeSec * 15.3 + 0.4);
  return clamp01(0.62 + 0.22 * slow + 0.08 * fast);
}

function flickerCandle(base: ShowBase): ShowParts {
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    const level = steady ? 0.85 : flameLevel(timeSec);
    // The outer lamps waver a little differently from the middle flame.
    base.lamps.forEach((id, index) => { out.brightness[id] = clamp01(level + (steady ? 0 : 0.06 * Math.sin(timeSec * 6.1 + index * 1.9))); });
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- running lights: d1..d8 one after another, at the speed knob's rate ---
function runningLights(base: ShowBase): ShowParts {
  const step = 0.16;
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    const count = base.lamps.length;
    if (!count) return out;
    const active = steady ? 0 : Math.floor(timeSec / step) % count;
    if (steady) for (const id of base.lamps) out.brightness[id] = 1;
    else out.brightness[base.lamps[active]] = 1;
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- Morse key: SOS, over and over ---
const MORSE_UNIT = 0.2; // seconds; keeps the lamp under 3 flashes a second
const MORSE_SOS = [1, 1, 1, 3, 3, 3, 1, 1, 1];

function morseKey(base: ShowBase): ShowParts {
  const presses: { start: number; end: number }[] = [];
  let cursor = 0;
  MORSE_SOS.forEach((length, index) => {
    presses.push({ start: cursor, end: cursor + length });
    cursor += length + (index % 3 === 2 ? 3 : 1);
  });
  const total = cursor + 4;
  const frame = (pressed: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    for (const id of base.lamps) out.brightness[id] = pressed ? 1 : 0;
    out.tone = pressed ? 660 : 0;
    return out;
  };
  return {
    at: timeSec => {
      const unit = (timeSec / MORSE_UNIT) % total;
      return frame(presses.some(press => unit >= press.start && unit < press.end));
    },
    steady: () => frame(true),
  };
}

// --- night light: fades on, stays on ---
function nightLight(base: ShowBase): ShowParts {
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    const level = steady ? 1 : smooth(timeSec / 1.4);
    for (const id of base.lamps) out.brightness[id] = level;
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- heartbeat: lub-dub, about 72 beats a minute ---
function heartbeat(base: ShowBase): ShowParts {
  const period = 0.84;
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    const local = timeSec % period;
    const level = steady ? 1 : Math.max(pulse(local, 0, 0.2, 0.04), 0.7 * pulse(local, 0.24, 0.22, 0.04));
    for (const id of base.lamps) out.brightness[id] = level;
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- desk thermometer: one reading in C then in F, and the lamp for how warm it is ---
function deskThermometer(spec: Spec, base: ShowBase): ShowParts {
  const cool = byColour(spec, 'green'), mild = byColour(spec, 'yellow'), warm = byColour(spec, 'red');
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    // The reading drifts across cool, mild and warm over 20 s: green below 20, yellow 20 to 24, red above 24.
    const celsius = 22 + (steady ? 0 : Math.round(5 * Math.sin(timeSec * 0.5)));
    const fahrenheit = Math.round(celsius * 9 / 5 + 32);
    const showF = steady ? false : Math.floor(timeSec / 3) % 2 === 1;
    out.screen = showF ? `${fahrenheit} F` : `${celsius} C`;
    const lamp = celsius < 20 ? cool : celsius <= 24 ? mild : warm;
    if (lamp) out.brightness[lamp] = 1;
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- music box: its own little tune; the three LEDs take turns on its notes ---
const NOTE_LENGTH = 0.32;
// An original six-note phrase in D major, gaps written as 0.
const MUSIC_BOX_TUNE = [587.33, 739.99, 880, 0, 739.99, 659.25, 587.33, 0, 440, 587.33, 659.25, 739.99, 587.33, 0, 0, 293.66];

function musicBox(base: ShowBase): ShowParts {
  const [buzzer] = base.buzzers;
  const length = MUSIC_BOX_TUNE.length * NOTE_LENGTH;
  const noteAt = (timeSec: number, steady: boolean) => {
    const index = steady ? 0 : Math.floor((timeSec % length) / NOTE_LENGTH);
    const local = steady ? 0 : (timeSec % length) - index * NOTE_LENGTH;
    return { index, frequency: MUSIC_BOX_TUNE[index], local };
  };
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    const { index, frequency, local } = noteAt(timeSec, steady);
    if (!frequency) return out;
    const level = steady ? 1 : clamp01(1 - local / (NOTE_LENGTH * 0.9));
    if (level <= 0) return out;
    const lamp = base.lamps[index % Math.max(1, base.lamps.length)];
    if (lamp) out.brightness[lamp] = level;
    if (buzzer) out.tone = frequency;
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- pixel art lamp: its own simple 5x5 pictures, one after another ---
const PIXEL_GREEN = 0x18a838, PIXEL_BLUE = 0x1c50e8, PIXEL_YELLOW = 0xf0c814, PIXEL_RED = 0xe8101c, PIXEL_WHITE = 0xf0f0ea, PIXEL_ORANGE = 0xf06a10;
/** Five rows from the top; letters are colours, '.' is off. */
const PIXEL_PICTURES: { rows: string[]; colours: Record<string, number> }[] = [
  { // heart
    rows: ['.R.R.', 'RRRRR', 'RRRRR', '.RRR.', '..R..'],
    colours: { R: PIXEL_RED },
  },
  { // house
    rows: ['..R..', '.RRR.', 'RRRRR', '.WBW.', '.WBW.'],
    colours: { R: PIXEL_RED, W: PIXEL_WHITE, B: PIXEL_BLUE },
  },
  { // rocket
    rows: ['..W..', '.WBW.', '.WWW.', 'RWWWR', '..O..'],
    colours: { W: PIXEL_WHITE, B: PIXEL_BLUE, R: PIXEL_RED, O: PIXEL_ORANGE },
  },
  { // smile
    rows: ['.Y.Y.', '.Y.Y.', '.....', 'Y...Y', '.YYY.'],
    colours: { Y: PIXEL_YELLOW },
  },
  { // flower
    rows: ['.Y.Y.', 'YYRYY', '.YYY.', '..G..', '.GG..'],
    colours: { Y: PIXEL_YELLOW, R: PIXEL_RED, G: PIXEL_GREEN },
  },
];
const picturePixels = ({ rows, colours }: (typeof PIXEL_PICTURES)[number]) => [...rows.join('')].map(letter => colours[letter] ?? 0);
const PIXEL_SECONDS = 3;

function pixelArtLamp(base: ShowBase): ShowParts {
  const frame = (timeSec: number): ShowFrame => {
    const picture = PIXEL_PICTURES[Math.floor(timeSec / PIXEL_SECONDS) % PIXEL_PICTURES.length];
    return { ...emptyFrame(base.lamps), pixels: picturePixels(picture) };
  };
  return { at: frame, steady: () => frame(0) };
}

// --- traffic lights: red, green, then yellow, as a real street crossing ---
function trafficLights(spec: Spec, base: ShowBase): ShowParts {
  const red = byColour(spec, 'red');
  const green = byColour(spec, 'green');
  const yellow = byColour(spec, 'yellow');
  const plan: [string | undefined, number][] = [[red, 4], [green, 4], [yellow, 1.5]];
  const period = plan.reduce((sum, [, seconds]) => sum + seconds, 0);
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    if (steady) {
      if (red) out.brightness[red] = 1;
      return out;
    }
    let local = timeSec % period;
    for (const [lamp, seconds] of plan) {
      if (local < seconds) {
        if (lamp) out.brightness[lamp] = 1;
        break;
      }
      local -= seconds;
    }
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- brass lantern: all three lamps steady ---
function brassLantern(base: ShowBase): ShowParts {
  const frame = (_timeSec: number, _steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    for (const id of base.lamps) out.brightness[id] = 1;
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

// --- any other circuit: lamps shine, or blink when a 555 drives them; a buzzer beeps, a screen says hello ---
const UNIT_SCALE: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, μ: 1e-6, k: 1e3, M: 1e6 };

/** The value printed in a label: "10k" is 10000, "10µF" is 0.00001. 0 when there is none. */
function labelValue(label: string | undefined): number {
  const match = /^\s*([\d.]+(?:e[+-]?\d+)?)\s*([pnuµμkM]?)/.exec(label ?? '');
  return match ? Number(match[1]) * (UNIT_SCALE[match[2]] ?? 1) : 0;
}

const USUAL_BLINK_HZ = 1.4;

/** How fast the circuit's 555 blinks, from its resistors and capacitor. 0 without a 555. */
export function timerBlinkHz(spec: Spec): number {
  const timer = spec.parts.find(part => isTimerType(part.type));
  if (!timer) return 0;
  const netOf = (...pins: string[]) => spec.nets.find(net => net.pins.some(([id, pin]) => id === timer.id && pins.includes(pin)))?.name;
  const discharge = netOf('Discharge', '7'), threshold = netOf('Threshold', '6');
  /** Total printed value of the parts of these types that sit on both nets. */
  const between = (isType: (type: string) => boolean, first: string | undefined, second?: string) => spec.parts
    .filter(part => isType(part.type))
    .filter(part => [first, second ?? first].every(name => spec.nets.some(net => net.name === name && net.pins.some(([id]) => id === part.id))))
    .reduce((sum, part) => sum + labelValue(part.label), 0);
  const isResistor = (type: string) => type === 'resistor' || type.startsWith('kc-r-');
  const farads = between(type => type === 'ecap' || type.startsWith('kc-c'), threshold);
  const second = between(isResistor, discharge, threshold);
  const first = between(isResistor, discharge) - second;
  const ohms = second > 0 ? first + 2 * second : 2 * between(isResistor, threshold);
  return farads > 0 && ohms > 0 ? 1 / (0.693 * ohms * farads) : USUAL_BLINK_HZ;
}

function genericShow(spec: Spec, base: ShowBase): ShowParts {
  // Never more than 3 flashes a second: faster can trigger seizures.
  const rate = Math.min(timerBlinkHz(spec), 3);
  const frame = (timeSec: number, steady: boolean): ShowFrame => {
    const out = emptyFrame(base.lamps);
    const lit = steady || rate <= 0 || (timeSec * rate) % 1 < 0.5;
    for (const id of base.lamps) out.brightness[id] = lit ? 1 : 0;
    out.tone = timeSec % 1.5 < 0.15 ? 880 : 0;
    out.screen = 'HELLO';
    out.pixels = picturePixels(PIXEL_PICTURES[0]);
    return out;
  };
  return { at: timeSec => frame(timeSec, false), steady: () => frame(0, true) };
}

const SHOWS: Record<string, (spec: Spec, base: ShowBase) => ShowParts> = {
  'light-theremin-3d': (_spec, base) => lightTheremin(base),
  'reaction-game-3d': reactionGame,
  'electronic-dice-3d': electronicDice,
  'mood-lamp-3d': moodLamp,
  'blowout-candle-3d': (_spec, base) => flickerCandle(base),
  'running-lights-3d': (_spec, base) => runningLights(base),
  'morse-key-3d': (_spec, base) => morseKey(base),
  'night-light-3d': (_spec, base) => nightLight(base),
  'heartbeat-3d': (_spec, base) => heartbeat(base),
  'desk-thermometer-3d': deskThermometer,
  'music-box-3d': (_spec, base) => musicBox(base),
  'pixel-art-lamp-3d': (_spec, base) => pixelArtLamp(base),
  'pico-triple-blink-3d': trafficLights,
  'traffic-lights-compact-3d': trafficLights,
  '18650-lantern-3d': (_spec, base) => brassLantern(base),
};

/** What the wires allow to light or sound in this circuit right now. */
export function showBase(spec: Spec, rendered: Rendered): ShowBase {
  const powered = poweredParts(spec, rendered);
  const off = offReason(spec, rendered, powered);
  return off ? { lamps: [], buzzers: [], matrices: [], screens: [], off } : powered;
}

/** The show for this circuit: its own by slug, or the generic one. Only powered parts take part. */
export function stillShow(spec: Spec, circuitName: string, base: ShowBase): ShowParts {
  const show = (Object.hasOwn(SHOWS, circuitName) ? SHOWS[circuitName] : genericShow)(spec, base);
  const powered = (frame: ShowFrame): ShowFrame => ({
    brightness: Object.fromEntries(base.lamps.map(id => [id, clamp01(frame.brightness[id] ?? 0)])),
    tone: base.buzzers.length ? frame.tone : 0,
    ...(base.matrices.length && frame.pixels ? { pixels: frame.pixels } : {}),
    ...(base.screens.length && frame.screen !== undefined ? { screen: frame.screen } : {}),
  });
  return { at: timeSec => powered(show.at(Math.max(0, timeSec))), steady: () => powered(show.steady()) };
}
