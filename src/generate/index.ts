import type { Parts } from '../types.ts';
import type { BuiltBlock, GenerateResult, SupplyId, Wish } from './types.ts';
import { makeServoGateSpec } from '../kinetic/index.ts';
import { blockRequiredPartTypes, buildBlock, getBlockDefinition } from './blocks.ts';
import { joinBlocks } from './join.ts';
import { microPythonFor } from './programs/index.ts';
import { missingPartTypes } from './parts.ts';
import { SUPPLIES } from './values.ts';

export type {
  BlockId,
  BlockNet,
  BlockOption,
  BlockPart,
  BlockWish,
  BoardKnobWish,
  BuiltBlock,
  ButtonLedWish,
  GenerateError,
  GenerateOk,
  GenerateResult,
  GeneratedProgram,
  LedBlockWish,
  LedCalculation,
  LedColour,
  MissingBlock,
  Ne555BlinkerWish,
  OptionCatalog,
  PicoButtonLedsWish,
  PicoBuzzerWish,
  PicoKnobDimmerWish,
  PicoLedsWish,
  PicoOledWish,
  PicoScreenWish,
  PowerSummary,
  PowerSwitchWish,
  ServoGateWish,
  SpeedPreset,
  SupplyId,
  SupplyOption,
  TimingCalculation,
  UsbLimiterWish,
  Wish,
} from './types.ts';
export { BLOCK_DEFINITIONS, buildBlock } from './blocks.ts';
export {
  STILL_CIRCUIT_RECIPES,
  STILL_RECIPE_BY_SLUG,
  type StillCircuitRecipe,
  type StillRecipeSlug,
} from './recipes.ts';
export {
  detectCurrentPowerChoice,
  powerChoicesForSpec,
  swapCircuitSupply,
  type PowerChoiceId,
  type PowerChoiceOption,
  type SwapSupplyResult,
} from './power-swap.ts';
export { joinBlocks } from './join.ts';
export { listOptions } from './options.ts';
export { KNOWN_PART_PINS, hasPin, missingPartTypes, partPinNames } from './parts.ts';
export { MICROPYTHON_DISCLAIMER, microPythonFor } from './programs/index.ts';
export {
  ECAP_VALUES_UF,
  LED_FORWARD_VOLTAGE,
  MAX_555_HZ,
  MAX_LED_CURRENT_MA,
  MAX_RESISTOR_POWER_W,
  MIN_555_HZ,
  MIN_LED_CURRENT_MA,
  RESISTORS_ON_HAND,
  CMOS_555_OUTPUT_DROP_V,
  SPEED_PRESETS_HZ,
  SUPPLIES,
  USER_POWER_CHOICES,
  calculate555Timing,
  calculateLedResistor,
  formatCapacitanceUf,
  formatResistance,
  roundUpResistor,
} from './values.ts';

/**
 * Turns a short wish (one or more circuit blocks plus a supply) into a validated Spec.
 * Pure function: no DOM, no filesystem access, no randomness.
 */
export function generate(wish: Wish, parts?: Parts): GenerateResult {
  if (!wish || !Array.isArray(wish.blocks) || wish.blocks.length === 0) {
    return { ok: false, error: 'Choose at least one circuit block.' };
  }

  const supplyId = (wish.supply ?? 'usb-5v') as string;
  if (supplyId === '18650' || supplyId === 'cell18650' || supplyId === 'bare-18650') {
    return {
      ok: false,
      error: 'A bare 18650 lithium cell is not allowed without a holder, fuse and protection.',
    };
  }
  const supply = SUPPLIES[supplyId as SupplyId];
  if (!supply) {
    return {
      ok: false,
      error: `Unknown supply "${supplyId}". Choose one of ${Object.keys(SUPPLIES).join(', ')}.`,
    };
  }

  const useUsbLimiter =
    supply.id === 'usb-5v-limited' || wish.blocks.some(block => block?.block === 'usb-5v-limiter');
  const usePowerSwitch =
    Boolean(wish.powerSwitch) || wish.blocks.some(block => block?.block === 'power-switch');

  const builtBlocks: BuiltBlock[] = [];
  for (const blockWish of wish.blocks) {
    if (!blockWish || typeof blockWish.block !== 'string') {
      return { ok: false, error: 'Each block entry must name a valid block.' };
    }
    const definition = getBlockDefinition(blockWish.block);
    if (!definition) {
      return { ok: false, error: `Unknown circuit block "${blockWish.block}".` };
    }

    const built = buildBlock(blockWish, supply);
    if (!built.ok) return built;

    const loadCount = wish.blocks.filter(
      item => item?.block !== 'power-switch' && item?.block !== 'usb-5v-limiter',
    ).length;
    const needsExternalPower =
      loadCount > 1 || !built.block.selfPoweredOnUsb || supply.id !== 'usb-5v' || useUsbLimiter || usePowerSwitch;
    const missing = missingPartTypes(
      blockRequiredPartTypes(definition.id, needsExternalPower, useUsbLimiter),
      parts,
    );
    if (missing.length > 0) {
      return {
        ok: false,
        error: `Block "${definition.id}" is unavailable because the parts catalog is missing: ${missing.join(', ')}.`,
      };
    }

    builtBlocks.push(built.block);
  }

  // Single 'servo-gate' block returns its complete pre-aligned kinetic + switches spec directly!
  if (wish.blocks.length === 1 && wish.blocks[0].block === 'servo-gate') {
    const sg = wish.blocks[0];
    const count = sg.ledColours ? sg.ledColours.length : (sg.ledCount ?? 2);
    const colour = sg.ledColours?.[0] ?? sg.ledColour ?? 'yellow';
    const spec = makeServoGateSpec({ armLengthMm: sg.armLengthMm, ledCount: count, ledColor: colour });
    if (wish.title) spec.title = wish.title;
    return {
      ok: true,
      spec,
      leds: [],
      timing: [],
      warnings: [],
      power: {
        supply: supply.id,
        voltageV: 5.0,
        supplyLimited: true,
        supplyLimitNote: 'Needs a 5 V >= 1.0 A USB-C power supply (Adafruit #1143 servo peak stall draw is 700 mA).',
        netVoltages: { vbus_in: 5.0, v5_lim: 4.8, gnd: 0 },
        knownDrawMa: 185,
        unknownDrawParts: [],
      },
      program: microPythonFor(spec) ?? undefined,
    };
  }
  if (wish.blocks.some(b => b.block === 'servo-gate')) {
    return { ok: false, error: 'Servo gate is a complete moving sculpture and is built on its own.' };
  }

  return joinBlocks(builtBlocks, {
    supply: supply.id,
    title: wish.title,
    parts,
    powerSwitch: wish.powerSwitch,
  });
}
