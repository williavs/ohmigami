// Curated hobby electronics kit basics group shown first in the Parts Shelf and Picker.
// Ownership filters nothing: every item here is a proven real STEP part that works in the picker.

export const BASICS_GROUP_ID = 'basics';

export const HOBBY_BASICS_IDS: readonly string[] = [
  // Passives: resistors, ceramic & electrolytic capacitors
  'kc-r-axial-din0207-l6-3m',
  'kc-r-axial-din0207-l-2',
  'kc-c-disc-d5-0mm-w2-5mm',
  'kc-c-disc-d7-5mm-w2-5mm',
  'kc-cp-radial-d5-0mm-p2-5',
  'kc-cp-radial-d6-3mm-p2-5',
  'kc-cp-radial-d10-0mm-p5',

  // LEDs: 3 mm, 5 mm, 10 mm in all colours, RGB, and IR LEDs
  'kc-led-d3-0mm',
  'kc-led-d3-0mm-green',
  'kc-led-d3-0mm-blue',
  'kc-led-d3-0mm-yellow',
  'kc-led-d3-0mm-white',
  'kc-led-d3-0mm-orange',
  'kc-led-d5-0mm',
  'kc-led-d5-0mm-green',
  'kc-led-d5-0mm-blue',
  'kc-led-d5-0mm-yellow',
  'kc-led-d5-0mm-white',
  'kc-led-d5-0mm-orange',
  'kc-led-d10-0mm',
  'kc-led-d10-0mm-green',
  'kc-led-d10-0mm-blue',
  'kc-led-d10-0mm-yellow',
  'kc-led-d10-0mm-white',
  'kc-led-d10-0mm-orange',
  'kc-led-d5-0mm-rgb',
  'kc-led-d5-0mm-irblack',
  'kc-led-d3-0mm-irblack',

  // Diodes: 1N4148, 1N4007, Schottky
  'kc-1n4148',
  'kc-1n4007',
  'kc-1n5819',
  'kc-1n5822',

  // Transistors, MOSFETs & Darlington switches
  'kc-2n2222',
  'kc-2n3904',
  'kc-2n3906',
  'kc-bc547',
  'kc-bc557',
  'kc-s8050',
  'kc-s8550',
  'kc-2n7000',
  'kc-bs170',
  'kc-irlz44n',
  'kc-irf520',
  'kc-tip120',
  'kc-tip31',

  // Voltage regulators & references
  'kc-7805',
  'kc-78l05',
  'kc-lm317',
  'kc-tl431',

  // Classic DIP chips
  'ne555',
  'kc-lm358',
  'kc-lm393',
  'kc-cd4017',
  'kc-74hc595',
  'kc-attiny85',
  'kc-l293d',
  'kc-uln2003',
  'kc-max7219',

  // Knobs, switches & buzzers
  'af-562-pot-10k',
  'kc-bourns-3296w-vertical',
  'kc-bourns-3386w-horizont',
  'kc-sw-push-6mm',
  'kc-sw-push-12mm-wuerth-4',
  'kc-sw-slide-ck-os102011',
  'sf-sw-slide-spdt',
  'fc-toggle-spdt',
  'kc-sw-dip-spstx04-slide',
  'kc-sw-dip-spstx08-slide',
  'kc-magneticbuzzer-projec',
  'kc-12x9-5rm7-6',
  'kc-tdk-ps1240p02bt-d12-2',

  // Sensors & input modules
  'kc-ldr-5mm',
  'kc-ntc-thermistor',
  'tf-hc-sr04',
  'af-6426-sths34pf80-ir-presence-m',
  'kc-tsop38238',
  'af-5939-ir-receiver',
  'af-512-analog-2-axis-joystick',
  'kc-dht11',
  'kc-ds18b20',
  'kc-lm35',
  'kc-tmp36',
  'af-4918-tca8418-keypad-matrix-an',
  'af-3013-ds3231',

  // Displays
  'kc-7segmentled-lts6760-l',
  'kc-ca56-12ewa-4digit',
  'af-1271-seven-segment-led-backpa',
  'af-870-mini-8x8-led-matrix-back',
  'af-1048-1-2-inch-8x8-led-matrix',
  'kc-wc1602a-lcd1602',

  // Relays & motors
  'kc-srd-05vdc-relay',
  'af-1143-micro-servo',
  'af-711-dc-toy-motor',
  'af-858-stepper-5v',

  // Screw terminals & battery holders
  'kc-phoenix-mkds-1-5-2-5',
  'kc-phoenix-mkds-1-5-3-5',
  'kc-eagle-12bh611-gr',
  'kc-keystone-2462-2xaa',
  'kc-mpd-bc2aapc-2xaa',

  // Classic boards: Pico, Pico W, Nano, Uno, ESP32 DevKit, ESP32-C3, ESP32-S3
  'pico',
  'kc-pico-2-w',
  'arduino-nano-r4',
  'arduino-uno-r4-wifi',
  'fc-esp32-devkit-v1',
  'af-5405-qtpy-esp32c3',
  'af-5426-qtpy-esp32-s3',
  'af-5323-esp32-s3-feather',
];

export const HOBBY_BASICS_SET: ReadonlySet<string> = new Set(HOBBY_BASICS_IDS);

export const HOBBY_BASICS_ORDER: ReadonlyMap<string, number> = new Map(
  HOBBY_BASICS_IDS.map((id, index) => [id, index]),
);

export function isHobbyBasic(id: string): boolean {
  return HOBBY_BASICS_SET.has(id);
}
