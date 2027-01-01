// Plain-language part search synonyms, query normalization, and kind groupings.
// Adapted from Tackjoint (GPL-3.0-or-later, commit 2f6fc5e: src/core/shelf.ts & src/picker.ts).
// Licensed under the GNU General Public License v3.0 or later (see LICENSE).

export const SEARCH_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  cap: ['cap', 'capacitor', 'electrolytic', 'ceramic'],
  caps: ['cap', 'capacitor', 'electrolytic', 'ceramic'],
  pot: ['pot', 'potentiometer', 'trimmer', 'ds3502', 'neoslider'],
  pots: ['pot', 'potentiometer', 'trimmer', 'ds3502', 'neoslider'],
  screen: ['screen', 'display', 'oled', 'tft', 'eink', 'epaper', 'alphanumeric', 'matrix', 'neopixel'],
  amp: ['amp', 'amplifier', 'max98357', 'max98306', 'dac', 'audio'],
  button: ['button', 'push button', 'tactile', 'switch', 'neokey'],
  knob: ['knob', 'potentiometer', 'rotary', 'encoder', 'trimmer', 'joystick', 'dial'],
  dial: ['dial', 'knob', 'potentiometer', 'rotary', 'encoder', 'trimmer'],
  speaker: ['speaker', 'amp', 'amplifier', 'buzzer', 'audio', 'max98357', 'max98306', 'sound'],
  resistor: ['resistor', 'ohm', 'axial', 'sip'],
  battery: ['battery', 'holder', 'aa', 'aaa', '9v', 'coin', '18650', 'cell'],
  switch: ['switch', 'slide', 'toggle', 'dip', 'button', 'relay'],
  '555': ['555', 'ne555', 'timer'],
  brain: ['brain', 'board', 'pico', 'arduino', 'esp32', 'qtpy', 'feather', 'attiny'],
  brains: ['brain', 'board', 'pico', 'arduino', 'esp32', 'qtpy', 'feather', 'attiny'],
  chip: ['chip', 'ic', 'ne555', 'lm358', 'lm393', '74hc595', 'cd4017', 'uln2003', 'max7219', 'attiny85'],
  mic: ['mic', 'microphone', 'i2s'],
  esp: ['esp', 'esp32', 'esp8266', 'qtpy', 'qt py', 'feather', 'huzzah'],
  neopixel: ['neopixel', 'ws2812', 'matrix', 'neodriver', 'neokey'],
  light: ['light', 'led', 'neopixel', 'lux', 'veml7700', 'opt4048', 'as7341', 'apds9960', 'vcnl'],
  lights: ['light', 'led', 'neopixel'],
  sound: ['sound', 'buzzer', 'speaker', 'audio', 'jack', 'amplifier', 'i2s', 'dac'],
  sensor: ['sensor', 'light', 'ldr', 'photoresistor', 'mic', 'microphone'],
  board: ['board', 'pico', 'qt py', 'feather', 'itsybitsy', 'kb2040', 'trinket', 'metro', 'pro mini'],
  power: ['power', 'usb', 'battery', 'charger', 'regulator', '7805', '78l05', 'lm317', 'tl431', 'fuse', 'powerboost', 'bq25185', 'tps610'],
  regulator: ['regulator', '7805', '78l05', 'lm317', 'buck', 'tl431'],
  plug: ['plug', 'connector', 'header', 'socket', 'jst', 'terminal', 'jack'],
  temp: ['temp', 'temperature', 'lm35', 'tmp36', 'bme280', 'bme680', 'ds18b20', 'dht11', 'sht', 'aht20', 'mcp9808', 'adt7410'],
  humidity: ['humidity', 'bme280', 'bme680', 'dht11', 'sht', 'aht20'],
  pressure: ['pressure', 'barometric', 'bme280', 'bmp', 'dps310', 'lps28', 'mpl3115', 'mprls'],
  motion: ['motion', 'accelerometer', 'imu', 'gyro', 'bno055', 'bno085', 'adxl343', 'lis3dh', 'lsm6', 'sths34'],
  pir: ['pir', 'presence', 'motion', 'sths34', 'ir'],
  distance: ['distance', 'tof', 'flight', 'vl53', 'vl6180', 'proximity', 'vcnl'],
  touch: ['touch', 'capacitive', 'mpr121', 'at42qt1010', 'tsc2007'],
  motor: ['motor', 'dc', 'stepper', '28byj', 'l293d', 'uln2003', 'drv8871', 'drv2605', 'a4988', 'tmc2209', 'stspin220', 'servo', 'solenoid'],
  eink: ['eink', 'e-ink', 'epaper', 'display'],
  ldr: ['ldr', 'photoresistor', 'photocell', 'light'],
  photoresistor: ['photoresistor', 'ldr', 'gl5528'],
  thermistor: ['thermistor', 'ntc', 'temp', 'temperature'],
  ntc: ['ntc', 'thermistor', 'ntcle'],
  mosfet: ['mosfet', 'irlz44n', 'irf520', '2n7000', 'bs170', 'transistor', 'fet'],
  transistor: ['transistor', '2n2222', '2n3904', '2n3906', 'bc547', 'bc557', 's8050', 's8550', 'tip120', 'tip31', 'npn', 'pnp', 'darlington', 'mosfet', 'irlz44n', 'irf520', '2n7000', 'bs170'],
  pnp: ['pnp', '2n3906', 'bc557', 's8550'],
  darlington: ['darlington', 'tip120', 'uln2003'],
  counter: ['counter', 'cd4017', '4017', 'chaser'],
  comparator: ['comparator', 'lm393'],
  attiny: ['attiny', 'attiny85', 'avr'],
  'to-220': ['to-220', '7805', 'lm317', 'irlz44n', 'irf520', 'tip120', 'tip31'],
  'to-92': ['to-92', '2n2222', '2n3904', '2n3906', 'bc547', 'bc557', 's8050', 's8550', '2n7000', 'bs170', '78l05', 'lm35', 'tmp36', 'ds18b20', 'tl431'],
  diode: ['diode', '1n4148', '1n4007', '1n5819', '1n5822', 'schottky'],
  schottky: ['schottky', '1n5819', '1n5822', 'diode'],
  lcd: ['lcd', '1602', 'lcd1602', 'wc1602a', 'hd44780', 'display'],
  '1602': ['1602', 'lcd1602', 'wc1602a', 'lcd'],
  ultrasonic: ['ultrasonic', 'hc-sr04', 'sr04', 'distance'],
  hcsr04: ['hc-sr04', 'sr04', 'ultrasonic'],
  ir: ['ir', 'tsop38238', '5939', 'infrared', 'remote', 'irblack'],
  rgb: ['rgb', 'led-d5-0mm-rgb', 'neopixel'],
  toggle: ['toggle', 'switch', 'spdt'],
  uno: ['uno', 'arduino', 'uno-r4'],
  nano: ['nano', 'arduino', 'nano-r4'],
  devkit: ['devkit', 'esp32', 'doit'],
  shift: ['shift', '74hc595', 'register'],
  opamp: ['opamp', 'op-amp', 'lm358'],
  stepper: ['stepper', '28byj', '858', 'uln2003', 'a4988', 'tmc2209'],
  servo: ['servo', '1143', 'micro servo'],
  '7seg': ['7-segment', 'seven-segment', 'lts6760', 'ca56', 'max7219'],
};

/** Plain-language kind groups shown in the picker and shelf. */
export const PLAIN_KIND_GROUPS: readonly { id: string; label: string; kinds: readonly string[] }[] = [
  { id: 'boards', label: 'Boards', kinds: ['board'] },
  { id: 'lights', label: 'Lights', kinds: ['led'] },
  { id: 'displays', label: 'Displays', kinds: ['display'] },
  { id: 'switches', label: 'Switches & knobs', kinds: ['switch', 'potentiometer', 'relay'] },
  { id: 'sensors', label: 'Sensors', kinds: ['sensor'] },
  { id: 'sound', label: 'Sound', kinds: ['buzzer', 'audio'] },
  { id: 'power', label: 'Power & motors', kinds: ['power', 'battery', 'fuse', 'motor', 'transistor', 'driver'] },
  { id: 'passives', label: 'Resistors & caps', kinds: ['resistor', 'capacitor', 'diode', 'crystal'] },
  { id: 'connectors', label: 'Connectors', kinds: ['connector', 'terminal'] },
  { id: 'chips', label: 'Chips & sockets', kinds: ['ic', 'socket', 'module'] },
];

const KIND_TO_GROUP = new Map<string, string>();
for (const group of PLAIN_KIND_GROUPS) {
  for (const kind of group.kinds) KIND_TO_GROUP.set(kind, group.id);
}

export function plainGroupForKind(kind: string): string {
  return KIND_TO_GROUP.get(kind) ?? 'chips';
}

/** Normalize sizes and punctuation so "5 mm" == "5mm", "6 x 6" == "6x6", "1.3 in" == "1.3in", "9 v" == "9v". */
export function normQuery(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/(\d)\s*mm\b/g, '$1mm')
    .replace(/(\d)\s*[x×]\s*(?=\d)/g, '$1x')
    .replace(/(\d)\s*in\b/g, '$1in')
    .replace(/(\d)\s*v\b/g, '$1v')
    .trim();
}

export type SearchableItem = {
  low: string;
  tokens: string[];
};

export function buildSearchable(name: string, kind: string, id: string, extra = ''): SearchableItem {
  const low = normQuery(`${name} ${kind} ${id} ${extra}`);
  const tokens = low.split(/[^a-z0-9.+/-]+/).filter(Boolean);
  return { low, tokens };
}

/** Lower score is a better match; returns Infinity when a word misses. */
export function matchQueryScore(item: SearchableItem, query: string): number {
  const normalized = normQuery(query);
  if (!normalized) return 0;
  const words = normalized.split(/\s+/).filter(Boolean);
  let total = 0;
  for (const word of words) {
    const alts = SEARCH_SYNONYMS[word] ?? [word];
    let best = Infinity;
    for (const alt of alts) {
      const nAlt = normQuery(alt);
      if (!item.low.includes(nAlt)) continue;
      if (nAlt.includes(' ') || item.tokens.includes(nAlt)) best = Math.min(best, 0);
      else if (item.tokens.some(token => token.startsWith(nAlt))) best = Math.min(best, 1);
      else best = Math.min(best, 2);
    }
    if (!Number.isFinite(best)) return Infinity;
    total += best;
  }
  return total;
}
