// Parts list data (groups, plain names, and ordering) kept separate from the Parts sheet UI.
// Parallel jobs such as hobby-basics can add a Basics group to PARTS_GROUPS without touching the sheet.
import type { CatalogEntry } from './parts-library.ts';
import { PLAIN_KIND_GROUPS } from './wiring/synonyms.ts';

export type PartsGroup = {
  id: string;
  label: string;
  kinds?: readonly string[];
  partIds?: readonly string[];
};

/** Filter groups offered in the Parts sheet. Add a Basics group at the front here when ready. */
export const PARTS_GROUPS: readonly PartsGroup[] = [
  ...PLAIN_KIND_GROUPS.map(group => ({
    id: group.id,
    label: group.label,
    kinds: group.kinds,
  })),
];

export function partMatchesGroup(entry: CatalogEntry, groupId: string): boolean {
  if (!groupId) return true;
  const group = PARTS_GROUPS.find(item => item.id === groupId);
  if (!group) return true;
  if (group.partIds && group.partIds.includes(entry.id)) return true;
  if (group.kinds && group.kinds.includes(entry.kind)) return true;
  return false;
}

/** Familiar everyday parts that open the Parts list in order (LED, button, knob, buzzer, light/sensor, display, motor, Pico). */
export const OPENING_PART_IDS: readonly string[] = [
  'kc-led-d5-0mm',
  'kc-sw-push-6mm',
  'mb-rotary-ec11e',
  'kc-12x9-5rm7-6',
  'kc-ldr-5mm',
  'af-938-oled-128x64',
  'af-711-dc-toy-motor',
  'kc-pico-2-w',
  'kc-bourns-3386w-horizont',
  'af-6049-i2s-mic',
  'af-4313-tft-1-3',
  'sf-sw-slide-spdt',
  'af-5646-neopixel-5x5',
  'kc-r-axial-din0207-l6-3m',
  'kc-c-disc-d5-0mm-w2-5mm',
  'kc-cp-radial-d5-0mm-p2-5',
  'af-4090-usbc-breakout',
  'kc-batteryholder-18650',
  'ne555',
];

const OPENING_RANK = new Map<string, number>(OPENING_PART_IDS.map((id, index) => [id, index]));

/** Group display order for parts after the familiar opening items (keeps everyday parts ahead of obscure boards). */
const SECONDARY_GROUP_ORDER = new Map<string, number>([
  ['lights', 0],
  ['switches', 1],
  ['sound', 2],
  ['sensors', 3],
  ['displays', 4],
  ['power', 5],
  ['passives', 6],
  ['boards', 7],
  ['chips', 8],
  ['connectors', 9],
]);

export function openingPartRank(entry: CatalogEntry): number {
  const exact = OPENING_RANK.get(entry.id);
  if (exact !== undefined) return exact;
  // Place the primary photoresistor / light sensor right beside buzzer/sensor.
  if (entry.id === 'kc-ldr-5mm') {
    return 4.5;
  }
  return Infinity;
}

export function comparePartsForDisplay(
  a: { entry: CatalogEntry; plainName: string; wireable: boolean },
  b: { entry: CatalogEntry; plainName: string; wireable: boolean },
): number {
  if (a.wireable !== b.wireable) return a.wireable ? -1 : 1;
  const rankA = openingPartRank(a.entry);
  const rankB = openingPartRank(b.entry);
  if (rankA !== rankB) return rankA - rankB;
  const groupA = PARTS_GROUPS.find(g => partMatchesGroup(a.entry, g.id))?.id ?? 'chips';
  const groupB = PARTS_GROUPS.find(g => partMatchesGroup(b.entry, g.id))?.id ?? 'chips';
  const gDiff = (SECONDARY_GROUP_ORDER.get(groupA) ?? 99) - (SECONDARY_GROUP_ORDER.get(groupB) ?? 99);
  if (gDiff !== 0) return gDiff;
  return a.plainName.localeCompare(b.plainName);
}

/** Ensures a non-wireable explanation stays one clear sentence. */
export function oneSentenceReason(reason: string): string {
  const clean = reason.trim().replace(/\s+/g, ' ');
  if (!clean) return 'This part cannot be wired automatically yet.';
  const dot = clean.search(/[.!?](?:\s|$)/);
  const sentence = dot >= 0 ? clean.slice(0, dot + 1) : `${clean}.`;
  return sentence;
}

/** Explicit plain-word names for everyday parts so rows read naturally at a glance. */
export const PLAIN_PART_NAMES: Readonly<Record<string, string>> = {
  'kc-led-d5-0mm': 'LED (5 mm)',
  'kc-led-d3-0mm': 'LED (3 mm)',
  'kc-led-d10-0mm': 'LED (10 mm)',
  'kc-led-d8-0mm': 'LED (8 mm)',
  'kc-sw-push-6mm': 'Push button',
  'kc-sw-push-12mm-wuerth-4': 'Large push button (12 mm)',
  'mb-rotary-ec11e': 'Rotary knob with click',
  'kc-bourns-3386w-horizont': 'Dial knob (trimmer)',
  'kc-bourns-3296w-vertical': 'Fine dial knob (multi-turn)',
  'kc-12x9-5rm7-6': 'Buzzer (12 mm)',
  'kc-tdk-ps1240p02bt-d12-2': 'Piezo buzzer',
  'af-6049-i2s-mic': 'Microphone sensor',
  'af-938-oled-128x64': 'OLED display (1.3 in)',
  'af-4440-oled-0-91': 'Small OLED display (0.91 in)',
  'af-4313-tft-1-3': 'Colour screen (1.3 in)',
  'af-2090-tft-2-8': 'Touch colour screen (2.8 in)',
  'af-5646-neopixel-5x5': '5x5 colour LED grid',
  'af-711-dc-toy-motor': 'DC toy motor',
  'af-1143-micro-servo': 'Micro servo motor',
  'af-858-stepper-5v': '5 V stepper motor',
  'kc-pico-2-w': 'Raspberry Pi Pico 2 W',
  'sf-sw-slide-spdt': 'Slide switch',
  'kc-sw-slide-ck-os102011': 'Small slide switch',
  'kc-r-axial-din0207-l6-3m': 'Resistor (1/4 W)',
  'kc-c-disc-d5-0mm-w2-5mm': 'Ceramic capacitor',
  'kc-cp-radial-d5-0mm-p2-5': 'Electrolytic capacitor',
  'kc-d-do-41-sod81-p10-16m': 'Diode (1N4007)',
  'af-4090-usbc-breakout': 'USB-C power socket',
  'kc-batteryholder-18650': '18650 battery holder',
  'af-2465-powerboost-1000c': '18650 charger and 5 V boost',
  'ne555': '555 timer chip',
  'kc-dip-8-w7-62mm': '8-pin chip (DIP-8)',
  'af-5405-qtpy-esp32c3': 'QT Py ESP32-C3 board',
  'af-4600-qtpy-samd21': 'QT Py SAMD21 board',
  'af-5302-kb2040': 'KB2040 board',
  'af-4481-itsybitsy-nrf52': 'ItsyBitsy nRF52840 board',
  'af-4062-feather-nrf52': 'Feather nRF52840 board',
};

/** Clean plain-word display label for a part row; full original name stays searchable. */
export function plainPartLabel(entry: CatalogEntry): string {
  const mapped = PLAIN_PART_NAMES[entry.id];
  if (mapped) return mapped;
  return entry.name
    .replace(/\s*\((?:Adafruit\s+\d+[^)]*|KiCad|shelf part|bare board[^)]*|MPD[^)]*|C&K[^)]*)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
