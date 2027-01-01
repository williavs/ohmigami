// Pure types for the lazy-loaded part-to-circuit wiring planner (src/wiring/).
import type { Spec } from '../types.ts';

/** Honest usability status shown on every part in the shelf and picker. */
export type WiringStatus = 'works' | 'decide' | 'model-only';

export type PinJob =
  | 'gnd'
  | 'v33'
  | 'v5'
  | 'vbat'
  | 'vin'
  | 'vout'
  | 'sda'
  | 'scl'
  | 'sck'
  | 'mosi'
  | 'miso'
  | 'cs'
  | 'i2s-bclk'
  | 'i2s-ws'
  | 'i2s-dout'
  | 'i2s-sel'
  | 'din'
  | 'adc'
  | 'gpio-in'
  | 'gpio-out'
  | 'gpio-io'
  | 'coil-a'
  | 'coil-b'
  | 'contact-com'
  | 'contact-no'
  | 'contact-nc'
  | 'anode'
  | 'cathode'
  | 'end-a'
  | 'end-b'
  | 'wiper'
  | 'enable'
  | 'reset'
  | 'backlight'
  | 'optional'
  | 'nc'
  | 'unknown';

export type PartWiringInfo = {
  id: string;
  status: WiringStatus;
  /** Short badge phrase shown in shelf/picker: "Auto-wires", "Fits, you decide ...", or "Model only". */
  badge: string;
  /** Plain one-sentence explanation for the detail panel or refusal. */
  reason: string;
  /** Family rule that matched this part, if any. */
  family: string;
  /** Pins whose job is left for the person to decide (empty for 'works' parts with no unknown pins). */
  decidePins: string[];
  /** Named part IDs to offer when a generic blank shape asks "Which one do you have?". */
  choices?: readonly string[];
  /** True when the part is a microcontroller board. */
  isBoard?: boolean;
  /** True when the part requires a microcontroller board to work. */
  needsBoard?: boolean;
  /** True when the part can run in a plain circuit without a board. */
  worksAlone?: boolean;
  /** Minimum GPIO pins needed on a board, when applicable. */
  minGpio?: number;
  /** Minimum ADC pins needed on a board, when applicable. */
  minAdc?: number;
  /** Nominal supply voltage required (V). */
  supplyV?: number;
  /** Typical operating current draw (mA). */
  drawMa?: number;
  /** Fixed 7-bit I2C address (e.g. 0x3c) when the part sits on an I2C bus. */
  i2cAddress?: number;
  /** Provenance / datasheet source for the pin mapping. */
  source?: string;
};

export type PickItem = {
  type: string;
  count: number;
};

export type AddedPartNote = {
  id: string;
  type: string;
  label: string;
  forPartId: string;
  reused: boolean;
  why: string;
};

export type OpenPinNote = {
  partId: string;
  partLabel: string;
  pin: string;
  why: string;
  required: boolean;
};

export type WiringProgram = {
  filename: string;
  language: 'micropython';
  code: string;
  disclaimer: string;
};

export type ElectricalSummary = {
  supplyV: number;
  logicV: number;
  totalDrawMa: number;
  supplyBudgetMa: number;
  i2cAddresses: number[];
  i2cPullupsAdded: boolean;
};

export type WirePlanOptions = {
  /** If true and chosen parts need a board while none is picked, automatically add the suggested board. */
  autoAddBoard?: boolean;
  /** Preferred board id when auto-adding a board (defaults to 'kc-pico-2-w'). */
  defaultBoard?: string;
  /** Optional title override for the resulting spec. */
  title?: string;
};

export type WirePlanOk = {
  ok: true;
  spec: Spec;
  /** Plain-language summary line per user part ("LED 5 mm: anode (long leg) to GP2 through a 330 ohm resistor"). */
  lines: string[];
  added: AddedPartNote[];
  openPins: OpenPinNote[];
  warnings: string[];
  notes: string[];
  suggestedBoard?: string;
  program: WiringProgram | null;
  electrical: ElectricalSummary;
};

export type WirePlanRefusal = {
  ok: false;
  /** One plain sentence explaining why the pile cannot be wired as chosen, with the way out. */
  error: string;
  /** Suggested board type id when the refusal is simply "needs a board". */
  suggestedBoard?: string;
  /** Suggested subset of picks when too many parts / pins were picked. */
  closestPicks?: PickItem[];
  openPins?: OpenPinNote[];
};

export type WirePlanResult = WirePlanOk | WirePlanRefusal;

export type CatalogWiringSummary = {
  byId: Record<string, PartWiringInfo>;
  counts: {
    works: number;
    decide: number;
    modelOnly: number;
    total: number;
  };
};
