// Groups all ready-to-wire catalog parts into plain-language families under 9 kinds,
// defines the ~16 hobby-kit "Usual" tiles (ordered by last use), variant chips, and live search.
import type { CatalogEntry, PartsCatalog } from '../parts-library.ts';
import type { CatalogWiringSummary, PartWiringInfo, SearchableItem } from '../wiring/index.ts';
import { buildSearchable, matchQueryScore, normQuery } from '../wiring/synonyms.ts';

export type PickerKindId =
  | 'lights'
  | 'switches'
  | 'sound'
  | 'sensors'
  | 'brains'
  | 'power'
  | 'motors'
  | 'chips'
  | 'passive';

export const PICKER_KINDS: readonly { id: PickerKindId; label: string }[] = [
  { id: 'lights', label: 'Lights' },
  { id: 'switches', label: 'Switches' },
  { id: 'sound', label: 'Sound' },
  { id: 'sensors', label: 'Sensors' },
  { id: 'brains', label: 'Brains' },
  { id: 'power', label: 'Power' },
  { id: 'motors', label: 'Motors' },
  { id: 'chips', label: 'Chips' },
  { id: 'passive', label: 'Passive' },
];

export const RESISTOR_VALUE_CHIPS: readonly string[] = [
  'Auto',
  '220 ohm',
  '330 ohm',
  '1 kOhm',
  '4.7 kOhm',
  '10 kOhm',
  '100 kOhm',
];

export type PartVariant = {
  id: string;
  label: string;
  size?: string;
  colour?: string;
};

export type PartFamily = {
  id: string;
  name: string;
  kind: PickerKindId;
  defaultId: string;
  usualRank?: number;
  variants: PartVariant[];
  resistorValues?: readonly string[];
  searchable: SearchableItem;
};

export type SearchTileResult = {
  familyId: string;
  partId: string;
  label: string;
  score: number;
};

type FamilySeed = {
  id: string;
  name: string;
  kind: PickerKindId;
  defaultId: string;
  usualRank?: number;
  extraKeywords?: string;
  resistorValues?: readonly string[];
};

const FAMILY_SEEDS: readonly FamilySeed[] = [
  // --- Usual 16 (hobby kit basics) ---
  { id: 'led', name: 'LED', kind: 'lights', defaultId: 'kc-led-d5-0mm', usualRank: 0, extraKeywords: 'led lamp bulb' },
  { id: 'light-stick', name: 'Light stick', kind: 'lights', defaultId: 'led-filament-38mm', usualRank: 1, extraKeywords: 'light stick led filament cob noodle tube bar glow' },
  { id: 'resistor', name: 'Resistor', kind: 'passive', defaultId: 'kc-r-axial-din0207-l6-3m', usualRank: 2, extraKeywords: 'resistor ohm axial pullup', resistorValues: RESISTOR_VALUE_CHIPS },
  { id: 'button', name: 'Button', kind: 'switches', defaultId: 'kc-sw-push-6mm', usualRank: 3, extraKeywords: 'button push tactile momentary' },
  { id: 'knob', name: 'Knob', kind: 'switches', defaultId: 'af-562-pot-10k', usualRank: 4, extraKeywords: 'knob pot potentiometer dial trimmer rotary' },
  { id: 'slide-switch', name: 'Slide switch', kind: 'switches', defaultId: 'kc-sw-slide-ck-os102011', usualRank: 5, extraKeywords: 'slide switch spdt on off' },
  { id: 'buzzer', name: 'Buzzer', kind: 'sound', defaultId: 'kc-magneticbuzzer-projec', usualRank: 6, extraKeywords: 'buzzer piezo beeper tone alarm' },
  { id: 'battery', name: 'Battery', kind: 'power', defaultId: 'kc-keystone-2462-2xaa', usualRank: 7, extraKeywords: 'battery holder cell power 18650' },
  { id: 'pico', name: 'Pico', kind: 'brains', defaultId: 'kc-pico-2-w', usualRank: 8, extraKeywords: 'pico raspberry pi rp2040 rp2350 board brain' },
  { id: 'ne555', name: '555', kind: 'chips', defaultId: 'ne555', usualRank: 9, extraKeywords: '555 ne555 timer blink oscillator' },
  { id: 'transistor', name: 'Transistor', kind: 'passive', defaultId: 'kc-2n2222', usualRank: 10, extraKeywords: 'transistor npn pnp mosfet fet darlington' },
  { id: 'capacitor', name: 'Capacitor', kind: 'passive', defaultId: 'kc-c-disc-d5-0mm-w2-5mm', usualRank: 11, extraKeywords: 'capacitor cap ceramic electrolytic' },
  { id: 'motor', name: 'Motor', kind: 'motors', defaultId: 'af-711-dc-toy-motor', usualRank: 12, extraKeywords: 'motor dc toy n20 gearmotor spin' },
  { id: 'screen', name: 'Screen', kind: 'lights', defaultId: 'af-4440-oled-0-91', usualRank: 13, extraKeywords: 'screen display oled tft' },
  { id: 'light-sensor', name: 'Light sensor', kind: 'sensors', defaultId: 'kc-ldr-5mm', usualRank: 14, extraKeywords: 'light sensor ldr photoresistor photocell lux' },
  { id: 'diode', name: 'Diode', kind: 'passive', defaultId: 'kc-1n4007', usualRank: 15, extraKeywords: 'diode rectifier flyback schottky' },
  { id: 'speaker-amp', name: 'Speaker amp', kind: 'sound', defaultId: 'af-3006-max98357a-amplifier', extraKeywords: 'speaker amp amplifier audio dac sound' },

  // --- Additional Lights families ---
  { id: 'text-screen', name: 'Text screen', kind: 'lights', defaultId: 'kc-wc1602a-lcd1602', extraKeywords: 'lcd 1602 16x2 character text screen display' },
  { id: 'number-led', name: 'Number LED', kind: 'lights', defaultId: 'kc-7segmentled-lts6760-l', extraKeywords: '7-segment 7seg digit number letter alphanumeric display' },
  { id: 'led-grid', name: 'LED grid', kind: 'lights', defaultId: 'af-1048-1-2-inch-8x8-led-matrix', extraKeywords: 'matrix 8x8 neopixel 5x5 grid sparkle light stick' },
  { id: 'eink-screen', name: 'e-Ink screen', kind: 'lights', defaultId: 'af-4086-2-13in-tri-color-eink-di', extraKeywords: 'eink e-ink epaper screen display' },
  { id: 'led-driver', name: 'LED driver', kind: 'lights', defaultId: 'kc-max7219', extraKeywords: 'max7219 led driver boost backlight' },

  // --- Additional Switches families ---
  { id: 'relay', name: 'Relay', kind: 'switches', defaultId: 'kc-srd-05vdc-relay', extraKeywords: 'relay coil spdt dpdt switch' },
  { id: 'dip-switch', name: 'DIP switch', kind: 'switches', defaultId: 'kc-sw-dip-spstx04-slide', extraKeywords: 'dip switch row bank' },
  { id: 'dial-switch', name: 'Number dial', kind: 'switches', defaultId: 'kc-nidec-copal-sh-7010c', extraKeywords: 'dial bcd rotary switch' },
  { id: 'power-switch', name: 'Power switch', kind: 'switches', defaultId: 'af-1400-push-button-powerswitch', extraKeywords: 'power button switch latch' },

  // --- Additional Sound families ---
  { id: 'audio-jack', name: 'Audio jack', kind: 'sound', defaultId: 'kc-jack-3-5mm-cui-sj-2', extraKeywords: 'jack headphone audio 3.5mm plug' },
  { id: 'microphone', name: 'Microphone', kind: 'sound', defaultId: 'af-6049-i2s-mic', extraKeywords: 'mic microphone sound voice i2s' },

  // --- Additional Sensors families ---
  { id: 'temp-sensor', name: 'Temp sensor', kind: 'sensors', defaultId: 'kc-dht11', extraKeywords: 'temp temperature humidity thermistor ntc dht11 ds18b20 lm35 tmp36 bme280 sht aht20' },
  { id: 'distance-sensor', name: 'Distance', kind: 'sensors', defaultId: 'tf-hc-sr04', extraKeywords: 'distance ultrasonic hc-sr04 laser tof vl53 vl6180 proximity' },
  { id: 'motion-sensor', name: 'Motion', kind: 'sensors', defaultId: 'af-6426-sths34pf80-ir-presence-m', extraKeywords: 'motion pir presence accelerometer gyro imu tilt compass' },
  { id: 'ir-receiver', name: 'IR remote', kind: 'sensors', defaultId: 'kc-tsop38238', extraKeywords: 'ir infrared remote receiver reflective' },
  { id: 'joystick', name: 'Joystick', kind: 'sensors', defaultId: 'af-512-analog-2-axis-joystick', extraKeywords: 'joystick thumbstick analog 2-axis' },
  { id: 'touch-sensor', name: 'Touch', kind: 'sensors', defaultId: 'af-1374-at42qt1010-standalone-mo', extraKeywords: 'touch capacitive pad mpr121' },
  { id: 'pressure-sensor', name: 'Pressure', kind: 'sensors', defaultId: 'af-1893-mpl3115a2-i2c-barometric', extraKeywords: 'pressure barometric altitude bmp dps310 lps' },
  { id: 'analog-sensor', name: 'Meter / ADC', kind: 'sensors', defaultId: 'af-1085-ads1115-16-bit-adc', extraKeywords: 'adc analog voltage current power meter fuel gauge' },
  { id: 'other-sensor', name: 'GPS & gas', kind: 'sensors', defaultId: 'af-4415-pa1010d-mini-gps-module', extraKeywords: 'gps gas air quality co2 magnetic hall sensor' },

  // --- Additional Brains families ---
  { id: 'arduino', name: 'Arduino', kind: 'brains', defaultId: 'arduino-nano-r4', extraKeywords: 'arduino uno nano metro trinket board brain' },
  { id: 'esp32', name: 'ESP32', kind: 'brains', defaultId: 'fc-esp32-devkit-v1', extraKeywords: 'esp32 esp8266 wifi huzzah devkit board brain' },
  { id: 'qtpy', name: 'QT Py', kind: 'brains', defaultId: 'af-5405-qtpy-esp32c3', extraKeywords: 'qtpy qt py tiny board brain' },
  { id: 'feather', name: 'Feather', kind: 'brains', defaultId: 'af-5323-esp32-s3-feather', extraKeywords: 'feather board brain' },
  { id: 'other-board', name: 'Mini boards', kind: 'brains', defaultId: 'af-3500-trinket-m0', extraKeywords: 'itsybitsy kb2040 trinket pro mini board brain' },
  { id: 'attiny', name: 'ATtiny85', kind: 'brains', defaultId: 'kc-attiny85', extraKeywords: 'attiny attiny85 avr dip8 chip brain' },

  // --- Additional Power families ---
  { id: 'usbc-power', name: 'USB-C power', kind: 'power', defaultId: 'af-4090-usbc-breakout', extraKeywords: 'usb usbc power plug 5v pd' },
  { id: 'lipo-charger', name: 'LiPo charger', kind: 'power', defaultId: 'af-2465-powerboost-1000c', extraKeywords: 'lipo charger powerboost battery solar boost' },
  { id: 'regulator', name: '5 V reg', kind: 'power', defaultId: 'kc-7805', extraKeywords: 'regulator 7805 78l05 lm317 buck boost tl431 voltage' },
  { id: 'fuse', name: 'Fuse', kind: 'power', defaultId: 'kc-fuseholder-tr5-littel', extraKeywords: 'fuse holder ptc safety protection' },
  { id: 'screw-block', name: 'Screw block', kind: 'power', defaultId: 'kc-phoenix-mkds-1-5-2-5', extraKeywords: 'screw terminal block wire phoenix' },
  { id: 'plug', name: 'Wire plug', kind: 'power', defaultId: 'kc-jst-xh-b2b-xh-a-1x02', extraKeywords: 'plug jst xh sma connector antenna' },

  // --- Additional Motors families ---
  { id: 'motor-driver', name: 'Motor driver', kind: 'motors', defaultId: 'kc-l293d', extraKeywords: 'motor driver l293d h-bridge drv8871 mosfet' },
  { id: 'stepper-driver', name: 'Stepper chip', kind: 'motors', defaultId: 'af-6109-a4988-stepper-motor-driv', extraKeywords: 'stepper driver a4988 tmc2209 stspin' },
  { id: 'servo-driver', name: 'Servo board', kind: 'motors', defaultId: 'af-815-16-channel-12-bit-pwm-se', extraKeywords: 'servo pca9685 haptic solenoid driver' },

  // --- Additional Chips families ---
  { id: 'op-amp', name: 'Op-amp', kind: 'chips', defaultId: 'kc-lm358', extraKeywords: 'opamp op-amp lm358 comparator lm393 chip ic' },
  { id: 'shift-reg', name: 'Shift reg', kind: 'chips', defaultId: 'kc-74hc595', extraKeywords: 'shift register 74hc595 counter cd4017 4017 chip ic' },
  { id: 'driver-chip', name: 'ULN2003', kind: 'chips', defaultId: 'kc-uln2003', extraKeywords: 'uln2003 darlington array driver chip ic' },
  { id: 'clock-rtc', name: 'Clock RTC', kind: 'chips', defaultId: 'af-3013-ds3231', extraKeywords: 'clock rtc ds3231 time calendar' },
  { id: 'expander', name: 'Pin expander', kind: 'chips', defaultId: 'af-4886-aw9523', extraKeywords: 'expander gpio mux i2c aw9523 mcp23017' },
  { id: 'module-other', name: 'Breakouts', kind: 'chips', defaultId: 'af-4471-mcp2221a-usb-to-gpio-adc', extraKeywords: 'eeprom memory ethernet bridge isolator fan module breakout' },
];

const RECENT_KEY = 'wire-studio-recent-families';
const MAX_RECENT = 24;

/** Maps every ready-to-wire catalog entry into exactly one family ID. */
function classifyEntryFamily(entry: CatalogEntry, info: PartWiringInfo): string {
  const id = entry.id;
  const low = `${entry.name} ${entry.subtitle ?? ''} ${id}`.toLowerCase();
  const fam = info.family;

  // LEDs & COB light sticks
  if (id.startsWith('led-filament-')) return 'light-stick';
  if (fam === 'led-2pin' || fam === 'led-rgb') return 'led';
  // Resistors
  if (fam === 'resistor-2pin' || fam === 'resistor-sip') return 'resistor';
  // Capacitors
  if (fam === 'cap-ceramic' || fam === 'cap-electrolytic') return 'capacitor';
  // Diodes
  if (fam === 'diode-2pin') return 'diode';
  // Transistors & MOSFETs
  if (fam === 'transistor-npn' || fam === 'transistor-pnp' || fam === 'transistor-mosfet') return 'transistor';
  // Buzzers
  if (fam === 'buzzer') return 'buzzer';
  // Audio
  if (fam === 'audio-analog-amp' || fam === 'audio-i2s' || fam === 'audio-trigger') return 'speaker-amp';
  if (fam === 'connector-audio-jack') return 'audio-jack';
  if (fam === 'sensor-i2s') return 'microphone';
  // Motors & motor drivers
  if (fam === 'motor-dc' || fam === 'motor-servo' || fam === 'motor-stepper-28byj') return 'motor';
  if (fam === 'motor-speed-board' || fam === 'driver-hbridge' || (fam === 'driver-mosfet' && !/tps61169/.test(id))) return 'motor-driver';
  if (fam === 'driver-stepper') return 'stepper-driver';
  if (fam === 'driver-i2c') return 'servo-driver';
  // Displays
  if (fam === 'display-hd44780') return 'text-screen';
  if (fam === 'display-7seg-1digit' || fam === 'display-7seg-4digit') return 'number-led';
  if (fam === 'display-neopixel' || fam === 'module-neopixel') return 'led-grid';
  if (fam === 'display-i2c' || fam === 'display-spi') {
    if (/eink|e-ink|epaper/.test(low)) return 'eink-screen';
    if (/8x8|matrix|grid/.test(low)) return 'led-grid';
    if (/segment|alphanumeric|4-digit|4-letter|14-seg/.test(low)) return 'number-led';
    return 'screen';
  }
  if (fam === 'ic-max7219' || /tps61169|is31fl3741/.test(id)) return 'led-driver';
  // Switches & knobs
  if (fam === 'switch-tactile' || fam === 'module-neokey' || /xkb-dm1|keypad/.test(low)) return 'button';
  if (fam === 'switch-spdt') return 'slide-switch';
  if (fam === 'potentiometer' || fam === 'switch-encoder' || fam === 'module-nav-encoder' || /ds3502|neoslider/.test(low)) return 'knob';
  if (fam === 'switch-dip') return 'dip-switch';
  if (fam === 'relay-driven') return 'relay';
  if (fam === 'switch-bcd') return 'dial-switch';
  if (fam === 'power-powerswitch') return 'power-switch';
  // Power & batteries & connectors
  if (fam === 'battery-alkaline' || fam === 'battery-coin' || fam === 'battery-liion') return 'battery';
  if (fam === 'power-usbc' || /husb238/.test(id)) return 'usbc-power';
  if (fam === 'power-boost' || fam === 'power-charger') return 'lipo-charger';
  if (fam === 'power-reg-5v' || fam === 'power-reg-adj' || fam === 'power-dcdc-78xx' || fam === 'power-boost-5v' || fam === 'power-buck-5v' || fam === 'ref-tl431') return 'regulator';
  if (fam === 'fuse') return 'fuse';
  if (fam === 'terminal') return 'screw-block';
  if (fam === 'connector-header' || fam === 'connector-sma') return 'plug';
  // Brains
  if (fam === 'board') {
    if (id === 'kc-attiny85') return 'attiny';
    if (id === 'pico' || id === 'kc-pico-2-w') return 'pico';
    if (/qt-?py/.test(low)) return 'qtpy';
    if (/arduino|metro/.test(low)) return 'arduino';
    if (/feather/.test(low)) return 'feather';
    if (/esp32|esp8266|huzzah/.test(low)) return 'esp32';
    return 'other-board';
  }
  // Classic DIP chips
  if (fam === 'ic-ne555') return 'ne555';
  if (fam === 'ic-lm358' || fam === 'ic-lm393') return 'op-amp';
  if (fam === 'ic-74hc595' || fam === 'ic-cd4017') return 'shift-reg';
  if (fam === 'ic-uln2003') return 'driver-chip';
  // Sensors
  if (fam === 'sensor-joystick') return 'joystick';
  if (fam === 'sensor-ultrasonic') return 'distance-sensor';
  if (fam === 'sensor-analog-temp' || fam === 'sensor-onewire') return 'temp-sensor';
  if (fam === 'sensor-divider') return id === 'kc-ldr-5mm' ? 'light-sensor' : 'temp-sensor';
  if (fam === 'sensor-digital') {
    if (/touch|at42qt/.test(low)) return 'touch-sensor';
    return 'ir-receiver';
  }
  if (fam === 'sensor-i2c') {
    if (/ldr|lux|light|veml|opt4048|as7341|apds9960|bh1750|tsl2591|ltr390|ltr329|color|uv\b/.test(low)) return 'light-sensor';
    if (/temp|humid|bme|sht|aht|mcp9808|adt7410|si7021|htu|pct2075|mlx906|tmp117|therm/.test(low)) return 'temp-sensor';
    if (/vl53|vl6180|vcnl|distance|flight|proximity/.test(low)) return 'distance-sensor';
    if (/sths34|accel|gyro|imu|bno0|lis3|lsm6|mpu6050|adxl|icm20|msa3|motion|tilt|pir|presence|compass|mag/.test(low)) return 'motion-sensor';
    if (/touch|mpr121|tsc2007|cap1188/.test(low)) return 'touch-sensor';
    if (/pressure|barom|altit|bmp|dps310|lps|mprls|mpl3115/.test(low)) return 'pressure-sensor';
    if (/adc|ads1115|ads1015|ina\d|lc7092|max1704|power meter|current|voltage|fuel/.test(low)) return 'analog-sensor';
    return 'other-sensor';
  }
  // Modules
  if (fam === 'module-i2c' || fam === 'module-spi') {
    if (/ds3231|pcf8523|rtc|clock/.test(low)) return 'clock-rtc';
    if (/expander|aw9523|mcp230|pca954|tca954|mux|gpio/.test(low)) return 'expander';
    return 'module-other';
  }

  return 'module-other';
}

function ledVariantInfo(entry: CatalogEntry): PartVariant {
  const id = entry.id;
  if (id === 'kc-led-d5-0mm-rgb') return { id, label: 'RGB 5 mm', size: '5 mm', colour: 'RGB' };
  if (id === 'kc-led-d5-0mm-irblack') return { id, label: 'IR 5 mm', size: '5 mm', colour: 'IR' };
  if (id === 'kc-led-d3-0mm-irblack') return { id, label: 'IR 3 mm', size: '3 mm', colour: 'IR' };
  const sizeMatch = /d(3|5|8|10)-0mm/.exec(id);
  const size = sizeMatch ? `${sizeMatch[1]} mm` : id === 'led' ? '5 mm' : undefined;
  const colourMatch = /-(green|blue|yellow|white|orange)$/.exec(id);
  const rawColour = colourMatch ? colourMatch[1] : 'red';
  const colour = rawColour.charAt(0).toUpperCase() + rawColour.slice(1);
  const flat = /flattop/.test(id) ? ' flat' : '';
  return {
    id,
    label: size ? `${colour} ${size}${flat}` : entry.name,
    size,
    colour: flat ? `${colour} flat` : colour,
  };
}

function variantLabelFor(familyId: string, entry: CatalogEntry): PartVariant {
  if (familyId === 'led') return ledVariantInfo(entry);
  if (familyId === 'light-stick') {
    const m = /led-filament-(\d+)(?:-(\d+))?mm/.exec(entry.id);
    if (m) return { id: entry.id, label: m[2] ? `${m[1]}.${m[2]} mm` : `${m[1]} mm` };
  }
  let label = entry.name
    .replace(/^Transistor\s+/i, '')
    .replace(/^MOSFET\s+/i, '')
    .replace(/^Darlington\s+/i, '')
    .replace(/^Schottky diode\s+/i, '')
    .replace(/^Diode\s+/i, '')
    .replace(/^Resistor\s+/i, '')
    .replace(/^Push button\s+/i, '')
    .replace(/^Trimmer knob\s+/i, 'Trimmer ')
    .replace(/^Screw terminal\s+/i, '')
    .replace(/^JST-XH plug\s+/i, 'JST ')
    .replace(/^DIP switch\s+/i, '')
    .replace(/^Relay\s+/i, '')
    .trim();
  if (!label) label = entry.name;
  return { id: entry.id, label };
}

/** Builds all non-empty part families from the catalog, ensuring every ready-to-wire part is included. */
export function buildPartFamilies(
  catalog: PartsCatalog,
  summary: CatalogWiringSummary,
): PartFamily[] {
  const buckets = new Map<string, CatalogEntry[]>();
  for (const seed of FAMILY_SEEDS) buckets.set(seed.id, []);

  for (const entry of catalog.entries) {
    const info = summary.byId[entry.id];
    if (!info || info.status !== 'works') continue;
    const familyId = classifyEntryFamily(entry, info);
    const list = buckets.get(familyId);
    if (list) list.push(entry);
    else buckets.get('module-other')!.push(entry);
  }

  const families: PartFamily[] = [];
  for (const seed of FAMILY_SEEDS) {
    const entries = buckets.get(seed.id) ?? [];
    if (entries.length === 0) continue;

    // Sort default first, then keep hobby-basics / plain order.
    const defaultEntry = entries.find(e => e.id === seed.defaultId) ?? entries[0];
    const sorted = [
      defaultEntry,
      ...entries
        .filter(e => e.id !== defaultEntry.id)
        .sort((a, b) => a.name.localeCompare(b.name)),
    ];

    const variants = sorted.map(e => variantLabelFor(seed.id, e));

    families.push({
      id: seed.id,
      name: seed.name,
      kind: seed.kind,
      defaultId: defaultEntry.id,
      usualRank: seed.usualRank,
      variants,
      resistorValues: seed.resistorValues,
      searchable: buildSearchable(seed.name, seed.kind, seed.id, seed.extraKeywords ?? ''),
    });
  }

  return families;
}

export function findFamilyForPart(families: readonly PartFamily[], partId: string): PartFamily | undefined {
  return families.find(family => family.variants.some(variant => variant.id === partId));
}

export function loadRecentFamilies(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function recordFamilyUse(familyId: string): string[] {
  const next = [familyId, ...loadRecentFamilies().filter(id => id !== familyId)].slice(0, MAX_RECENT);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    }
  } catch {
    // Storage unavailable (private browsing / node tests); ordering stays in-memory.
  }
  return next;
}

/** Returns the ~16 hobby-basics tiles ordered with this person's recently used families first. */
export function orderUsualFamilies(
  families: readonly PartFamily[],
  recentIds: readonly string[],
): PartFamily[] {
  const usual = families.filter(f => f.usualRank !== undefined);
  const recentIndex = new Map<string, number>();
  recentIds.forEach((id, idx) => recentIndex.set(id, idx));

  return [...usual].sort((a, b) => {
    const ra = recentIndex.get(a.id);
    const rb = recentIndex.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return (a.usualRank ?? 999) - (b.usualRank ?? 999);
  });
}

export type PartSearchIndex = {
  entry: CatalogEntry;
  family: PartFamily;
  searchable: SearchableItem;
};

export function buildPartSearchIndex(
  families: readonly PartFamily[],
  catalog: PartsCatalog,
  summary: CatalogWiringSummary,
): PartSearchIndex[] {
  const out: PartSearchIndex[] = [];
  for (const family of families) {
    for (const variant of family.variants) {
      const entry = catalog.byId[variant.id];
      if (!entry) continue;
      const info = summary.byId[entry.id];
      const extra = `${family.name} ${variant.label} ${entry.subtitle ?? ''} ${info?.reason ?? ''}`;
      out.push({
        entry,
        family,
        searchable: buildSearchable(entry.name, entry.kind, entry.id, extra),
      });
    }
  }
  return out;
}

/**
 * Searches across family names, synonyms, and individual ready-to-wire parts.
 * - Matches on a family name/synonym ("pot", "knob", "dial", "led") rank that family's default tile first.
 * - Matches on a specific variant ("bc547", "10mm blue", "bme280", "uno") surface that exact part tile first.
 */
export function searchPickerTiles(
  families: readonly PartFamily[],
  partIndex: readonly PartSearchIndex[],
  query: string,
  limit = 24,
): SearchTileResult[] {
  const normalized = normQuery(query);
  if (!normalized) return [];

  const results = new Map<string, SearchTileResult>();

  // 1. Direct family-name / family-synonym matches (e.g. "pot", "knob", "dial" -> Knob).
  for (const family of families) {
    const score = matchQueryScore(family.searchable, normalized);
    if (!Number.isFinite(score)) continue;
    const exactWordHit = family.searchable.tokens.includes(normalized);
    const usualBonus = family.usualRank !== undefined ? -0.35 : 0;
    const normName = normQuery(family.name);
    const exactNameBonus = normName === normalized ? -0.6 : normName.includes(normalized) ? -0.45 : exactWordHit ? -0.25 : 0;
    results.set(family.defaultId, {
      familyId: family.id,
      partId: family.defaultId,
      label: family.name,
      score: score + usualBonus + exactNameBonus,
    });
  }

  // 2. Individual part matches across all 439 ready-to-wire parts.
  for (const item of partIndex) {
    const score = matchQueryScore(item.searchable, normalized);
    if (!Number.isFinite(score)) continue;
    const partId = item.entry.id;
    const nameLow = normQuery(item.entry.name);
    const idLow = normQuery(partId);
    const directHit = nameLow.includes(normalized) || idLow.includes(normalized);
    const nameHit = directHit ? -0.45 : 0.25;
    const defaultBonus = partId === item.family.defaultId ? -0.1 : 0;
    const total = score + nameHit + defaultBonus;

    const existing = results.get(partId);
    if (!existing || total < existing.score) {
      results.set(partId, {
        familyId: item.family.id,
        partId,
        label: partId === item.family.defaultId && existing ? item.family.name : item.entry.name,
        score: total,
      });
    }
  }

  return [...results.values()]
    .sort((a, b) => a.score - b.score || a.label.localeCompare(b.label))
    .slice(0, limit);
}
