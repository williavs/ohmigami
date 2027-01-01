import type { Spec } from '../types.ts';

export type SupplyId =
  | 'usb-5v'
  | 'usb-5v-limited'
  | '18650-protected-5v'
  | '18650-bare'
  | 'coin-3v'
  | 'aa-2x-3v'
  | '3v3'
  | '9v';
export type LedColour = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'white';
export type SpeedPreset = 'very-slow' | 'slow' | 'medium' | 'fast' | 'very-fast';
export type BlockId =
  | 'ne555-blinker'
  | 'led'
  | 'button-led'
  | 'power-switch'
  | 'usb-5v-limiter'
  | 'pico-leds'
  | 'pico-button-leds'
  | 'pico-buzzer'
  | 'pico-oled'
  | 'pico-knob-dimmer'
  | 'pico-screen'
  | 'board-knob'
  | 'servo-gate';

export type Ne555BlinkerWish = {
  block: 'ne555-blinker';
  speed?: SpeedPreset | number;
  ledColour?: LedColour;
  ledColours?: LedColour[];
  ledCount?: number;
};

export type LedBlockWish = {
  block: 'led';
  ledColour?: LedColour;
  ledColours?: LedColour[];
  ledCount?: number;
};

export type PicoLedsWish = {
  block: 'pico-leds';
  ledColour?: LedColour;
  ledColours?: LedColour[];
  ledCount?: number;
};

export type PicoScreenWish = {
  block: 'pico-screen';
};

export type BoardKnobWish = {
  block: 'board-knob';
};

export type ServoGateWish = {
  block: 'servo-gate';
  armLengthMm?: number;
  ledColour?: LedColour;
  ledColours?: LedColour[];
  ledCount?: number;
};

export type ButtonLedWish = {
  block: 'button-led';
  ledColour?: LedColour;
  ledColours?: LedColour[];
  ledCount?: number;
};

export type PowerSwitchWish = {
  block: 'power-switch';
};

export type UsbLimiterWish = {
  block: 'usb-5v-limiter';
};

export type PicoButtonLedsWish = {
  block: 'pico-button-leds';
  ledColour?: LedColour;
  ledColours?: LedColour[];
  ledCount?: number;
};

export type PicoBuzzerWish = {
  block: 'pico-buzzer';
};

export type PicoOledWish = {
  block: 'pico-oled';
};

export type PicoKnobDimmerWish = {
  block: 'pico-knob-dimmer';
  ledColour?: LedColour;
  ledColours?: LedColour[];
  ledCount?: number;
};

export type BlockWish =
  | Ne555BlinkerWish
  | LedBlockWish
  | ButtonLedWish
  | PowerSwitchWish
  | UsbLimiterWish
  | PicoLedsWish
  | PicoButtonLedsWish
  | PicoBuzzerWish
  | PicoOledWish
  | PicoKnobDimmerWish
  | PicoScreenWish
  | BoardKnobWish
  | ServoGateWish;

export type Wish = {
  title?: string;
  supply?: SupplyId;
  powerSwitch?: boolean;
  blocks: BlockWish[];
};

export type TimingCalculation = {
  targetHz: number;
  actualHz: number;
  dutyCycle: number;
  r1Ohm: number;
  r2Ohm: number;
  capacitanceUf: number;
};

export type LedCalculation = {
  ledId: string;
  resistorId: string;
  colour: LedColour;
  forwardVoltageV: number;
  driveVoltageV: number;
  resistanceOhm: number;
  currentMa: number;
  powerW: number;
};

export type BlockPart = {
  id: string;
  type: string;
  label?: string;
};

export type BlockNet = {
  name: string;
  color: string;
  pins: [string, string][];
  role: 'signal' | 'local-power';
  voltageV?: number;
  insulated?: boolean;
};

export type BuiltBlock = {
  block: BlockId;
  title: string;
  role?: 'load' | 'power-switch' | 'usb-limiter';
  parts: BlockPart[];
  nets: BlockNet[];
  sharedPlusPins: [string, string][];
  sharedGroundPins: [string, string][];
  selfPoweredOnUsb: boolean;
  timing?: TimingCalculation;
  leds: LedCalculation[];
  knownDrawMa: number;
  unknownDrawParts: string[];
};

export type PowerSummary = {
  supply: SupplyId;
  voltageV: number;
  supplyLimited: boolean;
  supplyLimitNote: string;
  netVoltages: Record<string, number>;
  knownDrawMa: number;
  unknownDrawParts: string[];
};

export type MissingBlock = {
  block: BlockId;
  missingPartTypes: string[];
  reason: string;
};

export type GeneratedProgram = {
  filename: string;
  code: string;
  disclaimer: string;
};

export type GenerateOk = {
  ok: true;
  spec: Spec;
  power: PowerSummary;
  timing: TimingCalculation[];
  leds: LedCalculation[];
  warnings: string[];
  program?: GeneratedProgram;
};

export type GenerateError = {
  ok: false;
  error: string;
};

export type GenerateResult = GenerateOk | GenerateError;

export type SupplyOption = {
  id: SupplyId;
  label: string;
  voltageV: number;
  netName: string;
  maxMa?: number;
  userFacing?: boolean;
};

export type BlockOption = {
  id: BlockId;
  name: string;
  description: string;
  requiredPartTypes: readonly string[];
  supportedSupplies: readonly SupplyId[];
  supportsLedColour: boolean;
  ledCountRange?: { min: number; max: number };
  supportsSpeed: boolean;
};

export type OptionCatalog = {
  blocks: BlockOption[];
  missingBlocks: MissingBlock[];
  ledColours: { id: LedColour; forwardVoltageV: number }[];
  speeds: {
    presets: { id: SpeedPreset; hz: number }[];
    minHz: number;
    maxHz: number;
  };
  supplies: SupplyOption[];
};
