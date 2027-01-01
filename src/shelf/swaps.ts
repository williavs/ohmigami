// Single proven pin-mapping table for swapping harness parts with public/lib parts.
// No swap is offered unless a part shares the same kind and has an explicit proven mapping below.
import { placedBox3 } from '../engine/math.ts';
import type { CatalogEntry, PartsCatalog } from '../parts-library.ts';
import type { Spec, SpecPart, V3 } from '../types.ts';

export const LIBRARY_SPEC_FORMAT = 'wire-studio-library-v1';
export const LIBRARY_SPEC_NOTE = 'Parts marked part_source: "library" come from the built-in parts library.';

export type SwapFamilyId =
  | 'resistor'
  | 'led'
  | 'diode'
  | 'ceramic-capacitor'
  | 'electrolytic-capacitor'
  | 'potentiometer'
  | 'button'
  | 'buzzer'
  | 'power-input'
  | 'pico'
  | 'st7789'
  | 'i2s-mic'
  | 'powerboost';

export type PinSwapRule = {
  family: SwapFamilyId;
  kind: string;
  harnessType: string;
  polarized: boolean;
  roles: readonly string[];
  harnessPins: readonly string[];
  /** Accepted role-ordered pin-name tuples in public/lib/index.json. */
  libraryPinVariants: readonly (readonly string[])[];
  /** Extra predicate beyond kind + exact pin-variant match (e.g. ceramic vs electrolytic). */
  matchLibrary: (entry: CatalogEntry) => boolean;
  /** Provenance explaining why this pin mapping is physically and electrically valid. */
  source: string;
};

/** Same legs, but not the same job: IR LEDs give no visible light, 1/8 W resistors run hot where 1/4 W is meant, 24 V buzzers will not sound on 3.3/5 V. */
const behavesDifferently = (entry: CatalogEntry): boolean =>
  /^IR LED|1\/8 W|24\s*V/i.test(`${entry.name} ${entry.subtitle ?? ''}`) || entry.id === 'kc-indicator-pui-ai-1440';

const isElectrolyticModel = (entry: CatalogEntry): boolean =>
  /CP_|electrolytic/i.test(`${entry.stepSource ?? ''} ${entry.name} ${entry.subtitle ?? ''}`);

const PICO_PINS = [
  'GP0', 'GP1', 'GND1', 'GP2', 'GP3', 'GP4', 'GP5', 'GND2',
  'GP6', 'GP7', 'GP8', 'GP9', 'GND3', 'GP10', 'GP11', 'GP12',
  'GP13', 'GND4', 'GP14', 'GP15', 'GP16', 'GP17', 'GND5', 'GP18',
  'GP19', 'GP20', 'GP21', 'GND6', 'RUN', 'GP22', 'GND7', 'GP26',
  'GP27', 'GP28', 'ADC_VREF', '3V3', '3V3_EN', 'GND8', 'VSYS', 'VBUS',
] as const;

/**
 * The one table of proven swap mappings between public/parts and public/lib.
 * Every offered swap in the app comes strictly from this table.
 */
export const PIN_SWAP_TABLE: readonly PinSwapRule[] = [
  {
    family: 'resistor',
    kind: 'resistor',
    harnessType: 'resistor',
    polarized: false,
    roles: ['end0', 'end1'],
    harnessPins: ['Pin 0', 'Pin 1'],
    libraryPinVariants: [['1', '2']],
    matchLibrary: entry => entry.meta.pins.length === 2,
    source:
      'KiCad Resistor_THT (R_Axial_DIN*): two-lead non-polarized axial resistor; Pin 0 <-> 1 and Pin 1 <-> 2 work either way round.',
  },
  {
    family: 'led',
    kind: 'led',
    harnessType: 'led',
    polarized: true,
    roles: ['cathode', 'anode'],
    harnessPins: ['cathode', 'anode'],
    libraryPinVariants: [
      ['K', 'A'],
      ['1', '2'],
    ],
    matchLibrary: entry => entry.meta.pins.length === 2,
    source:
      'KiCad LED_THT (and Tackjoint shelf): pin 1 is cathode (K), pin 2 is anode (A). Verified to 0.005 mm against public/parts/led in test/lib.ts.',
  },
  {
    family: 'diode',
    kind: 'diode',
    harnessType: 'diode',
    polarized: true,
    roles: ['cathode', 'anode'],
    harnessPins: ['cathode', 'anode'],
    libraryPinVariants: [
      ['K', 'A'],
      ['1', '2'],
    ],
    matchLibrary: entry => entry.meta.pins.length === 2,
    source:
      'KiCad Diode_THT (D_DO-41_*, D_DO-35_*): pin 1 is cathode (K, banded end), pin 2 is anode (A). Pins proven on 3D solid by tools/import_shelf.py.',
  },
  {
    family: 'ceramic-capacitor',
    kind: 'capacitor',
    harnessType: 'cerc',
    polarized: false,
    roles: ['end0', 'end1'],
    harnessPins: ['0', '1'],
    libraryPinVariants: [['1', '2']],
    matchLibrary: entry => entry.meta.pins.length === 2 && !isElectrolyticModel(entry),
    source:
      'KiCad Capacitor_THT (C_Disc_*, C_Axial_*): two-lead non-polarized ceramic capacitor; 0 <-> 1 and 1 <-> 2 work either way round.',
  },
  {
    family: 'electrolytic-capacitor',
    kind: 'capacitor',
    harnessType: 'ecap',
    polarized: true,
    roles: ['plus', 'minus'],
    harnessPins: ['+', '-'],
    libraryPinVariants: [
      ['+', '-'],
      ['1', '2'],
    ],
    matchLibrary: entry => entry.meta.pins.length === 2 && isElectrolyticModel(entry),
    source:
      'KiCad Capacitor_THT (CP_Radial_*, CP_Axial_*): pin 1 is plus (+), pin 2 is minus (-). Ceramic disc capacitors are excluded.',
  },
  {
    family: 'potentiometer',
    kind: 'potentiometer',
    harnessType: 'pot',
    polarized: false,
    roles: ['ccw', 'wiper', 'cw'],
    harnessPins: ['leg1', 'wiper', 'leg2'],
    libraryPinVariants: [['1', '2', '3']],
    matchLibrary: entry => entry.meta.pins.length === 3,
    source:
      'KiCad Potentiometer_THT Bourns footprints: pin 1 = end 1 (CCW), pin 2 = wiper, pin 3 = end 2 (CW).',
  },
  {
    family: 'button',
    kind: 'switch',
    harnessType: 'button',
    polarized: false,
    roles: ['side0', 'side1'],
    harnessPins: ['leg0', 'leg1'],
    libraryPinVariants: [['1', '2']],
    matchLibrary: entry => Boolean(entry.meta.joined && entry.meta.joined.length === 2 && entry.meta.pins.length === 4),
    source:
      'KiCad tactile push buttons (SW_PUSH_6mm, 12mm, KSA/KSL): legs 1/1b and 2/2b are internally joined pairs across the momentary contact.',
  },
  {
    family: 'buzzer',
    kind: 'buzzer',
    harnessType: 'speaker',
    polarized: true,
    roles: ['plus', 'minus'],
    harnessPins: ['pin1', 'pin2'],
    libraryPinVariants: [['+', '-']],
    matchLibrary: entry => entry.meta.pins.length === 2,
    source:
      'KiCad Buzzer_Beeper low-voltage piezo/magnetic buzzers: pad 1 = +, pad 2 = - (24 V indicator models excluded).',
  },
  {
    family: 'power-input',
    kind: 'terminal',
    harnessType: 'power',
    polarized: true,
    roles: ['plus', 'gnd'],
    harnessPins: ['5.0V', 'GND'],
    libraryPinVariants: [['2', '1'], ['VBUS', 'GND']],
    matchLibrary: entry =>
      (entry.kind === 'terminal' && entry.meta.pins.length === 2) || entry.id === 'af-4090-usbc-breakout',
    source:
      '2-pin Phoenix screw terminal (pin 2 = +5 V, pin 1 = GND) or Adafruit 4090 USB-C breakout (VBUS, GND) replacing the procedural power block.',
  },
  {
    family: 'pico',
    kind: 'board',
    harnessType: 'pico',
    polarized: true,
    roles: PICO_PINS,
    harnessPins: PICO_PINS,
    libraryPinVariants: [PICO_PINS],
    matchLibrary: entry => entry.id === 'kc-pico-2-w',
    source:
      'Raspberry Pi Pico and Pico 2 W share the identical 40-pin header footprint and pin names (pico-2-w-datasheet.pdf).',
  },
  {
    family: 'st7789',
    kind: 'display',
    harnessType: 'st7789',
    polarized: true,
    roles: ['VIN', '3V3', 'GND', 'SCK', 'MISO', 'MOSI', 'CS', 'RST', 'DC', 'SDCS', 'LITE'],
    harnessPins: ['VIN', '3V3', 'GND', 'SCK', 'MISO', 'MOSI', 'TFT_CS', 'RST', 'DC', 'SD_CS', 'LITE'],
    libraryPinVariants: [['VIN', '3V3', 'GND', 'SCK', 'MISO', 'MOSI', 'CS', 'RST', 'DC', 'SDCS', 'LITE']],
    matchLibrary: entry => entry.id === 'af-4313-tft-1-3',
    source:
      'Adafruit 4313 1.3in 240x240 ST7789 IPS TFT: same physical board and 11-pin SPI header as core st7789.',
  },
  {
    family: 'i2s-mic',
    kind: 'sensor',
    harnessType: 'inmp441',
    polarized: true,
    roles: ['VDD', 'GND', 'DOUT', 'BCLK', 'WS', 'SEL'],
    harnessPins: ['VDD', 'GND', 'SD', 'SCK', 'WS', 'L/R'],
    libraryPinVariants: [['VDD', 'GND', 'DOUT', 'BCLK', 'WS', 'SEL']],
    matchLibrary: entry => entry.id === 'af-6049-i2s-mic',
    source:
      'Adafruit 6049 ICS43434 I2S MEMS microphone: 1-to-1 electrical match to INMP441 I2S pins (VDD, GND, DOUT/SD, BCLK/SCK, WS, SEL/L/R).',
  },
  {
    family: 'powerboost',
    kind: 'power',
    harnessType: 'charger',
    polarized: true,
    roles: ['USB', 'G1', 'BAT', 'EN', 'LBO', 'G2', '5V', 'G3'],
    harnessPins: ['USB', 'G1', 'BAT', 'EN', 'LBO', 'GND', '5V', 'G2'],
    libraryPinVariants: [['USB', 'GND', 'BAT', 'EN', 'LBO', 'GND2', '5V', 'GND3']],
    matchLibrary: entry => entry.id === 'af-2465-powerboost-1000c',
    source:
      'Adafruit 2465 PowerBoost 1000C Rev B: identical 8-pin header to public/parts/charger.',
  },
];

export type ResolvedSwap = {
  rule: PinSwapRule;
  pins: readonly string[];
};

function matchPinVariant(
  entry: CatalogEntry,
  variants: readonly (readonly string[])[],
): readonly string[] | undefined {
  const actual = entry.meta.pins.map(([name]) => name);
  for (const variant of variants) {
    if (variant.every(pin => actual.includes(pin))) {
      return variant;
    }
  }
  return undefined;
}

/** Finds the proven swap family and role-ordered pins for a part type, or undefined if none is proven. */
export function resolveSwap(typeId: string, catalog: PartsCatalog): ResolvedSwap | undefined {
  const entry = catalog.byId[typeId];
  if (!entry || entry.unprovenReason || behavesDifferently(entry)) return undefined;

  for (const rule of PIN_SWAP_TABLE) {
    if (entry.source === 'parts' && entry.id === rule.harnessType) {
      const pins = matchPinVariant(entry, [rule.harnessPins]);
      if (pins) return { rule, pins };
      return undefined;
    }
    if (entry.source === 'lib' && (entry.kind === rule.kind || rule.family === 'power-input') && rule.matchLibrary(entry)) {
      const pins = matchPinVariant(entry, rule.libraryPinVariants);
      if (pins) return { rule, pins };
    }
  }
  return undefined;
}

/** Maps a library entry to the harness type it can replace, or undefined if unmapped. */
export function resolveSwapHarnessType(entry: CatalogEntry, catalog: PartsCatalog): string | undefined {
  const resolved = resolveSwap(entry.id, catalog);
  return resolved?.rule.harnessType;
}

/** Returns all other catalog entries that can legally take the place of `typeId`. Empty if unmapped. */
export function swapCandidatesFor(typeId: string, catalog: PartsCatalog): CatalogEntry[] {
  const current = resolveSwap(typeId, catalog);
  if (!current) return [];
  const matches: CatalogEntry[] = [];
  for (const entry of catalog.entries) {
    if (entry.id === typeId) continue;
    const other = resolveSwap(entry.id, catalog);
    if (other && other.rule.family === current.rule.family) {
      matches.push(entry);
    }
  }
  // Put harness part first if swapping back, otherwise sort library options by name.
  return matches.sort((a, b) => {
    if (a.source !== b.source) return a.source === 'parts' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** Returns the pin-name translation map from `fromType` to `toType`, or undefined if not a proven swap. */
export function pinMapBetween(
  fromType: string,
  toType: string,
  catalog: PartsCatalog,
): Record<string, string> | undefined {
  const from = resolveSwap(fromType, catalog);
  const to = resolveSwap(toType, catalog);
  if (!from || !to || from.rule.family !== to.rule.family || from.pins.length !== to.pins.length) return undefined;
  const map: Record<string, string> = {};
  for (let i = 0; i < from.pins.length; i++) {
    map[from.pins[i]] = to.pins[i];
  }
  return map;
}

/** Lists unique library part types used in `spec` (marked via `part_source` or present in `public/lib`). */
export function usesLibraryParts(spec: Spec, catalog: PartsCatalog): string[] {
  const found = new Set<string>();
  for (const part of spec.parts) {
    if (part.part_source === 'library' || catalog.byId[part.type]?.source === 'lib') {
      found.add(part.type);
    }
  }
  return [...found].sort();
}

/** Keeps `part_source: "library"` and `spec.library` synchronized with the parts in `spec`. */
export function syncLibraryMetadata(spec: Spec, catalog: PartsCatalog): Spec {
  const nextParts: SpecPart[] = spec.parts.map(part => {
    const entry = catalog.byId[part.type];
    const isLib = entry ? entry.source === 'lib' : part.part_source === 'library';
    const copy: SpecPart = { ...part };
    if (isLib) copy.part_source = 'library';
    else delete copy.part_source;
    return copy;
  });

  const libTypes = usesLibraryParts({ ...spec, parts: nextParts }, catalog);
  const nextSpec: Spec = { ...spec, parts: nextParts };
  if (libTypes.length > 0) {
    nextSpec.library = {
      format: LIBRARY_SPEC_FORMAT,
      note: LIBRARY_SPEC_NOTE,
      parts: libTypes,
    };
  } else {
    delete nextSpec.library;
  }
  return nextSpec;
}

/**
 * Replaces one part's type with a proven swap candidate, remapping all its net pins and preserving its label.
 * Clamps z so the swapped part stays above `tableZ`.
 */
export function swapPartInSpec(
  spec: Spec,
  partId: string,
  newType: string,
  catalog: PartsCatalog,
  tableZ = -12,
): Spec {
  const existing = spec.parts.find(part => part.id === partId);
  if (!existing) throw new Error(`Part "${partId}" is not in this circuit.`);
  const pinMap = pinMapBetween(existing.type, newType, catalog);
  if (!pinMap) {
    throw new Error(`No proven pin mapping exists between "${existing.type}" and "${newType}".`);
  }

  const next = structuredClone(spec);
  const target = next.parts.find(part => part.id === partId)!;
  target.type = newType;
  // Preserve label value as-is; never overwrite with the replacement part's generic catalog name.

  const meta = catalog.metas[newType];
  if (meta) {
    const rot = (target.rot ?? [0, 0, 360]) as V3;
    const box = placedBox3(target.pos, rot, meta.box);
    if (box[4] < tableZ) {
      const lift = Math.ceil((tableZ - box[4]) * 1000) / 1000;
      target.pos = [target.pos[0], target.pos[1], target.pos[2] + lift];
    }
  }

  for (const net of next.nets) {
    net.pins = net.pins.map(([id, pin]): [string, string] => {
      if (id !== partId) return [id, pin];
      const mapped = pinMap[pin];
      if (!mapped) {
        throw new Error(`Pin "${pin}" on "${partId}" (${existing.type}) has no mapping to "${newType}".`);
      }
      return [id, mapped];
    });
  }

  return syncLibraryMetadata(next, catalog);
}
