// Pure state and validation for the "Make your own" sheet.
// Uses listOptions() and generate() directly so no block rules are duplicated here.
import { generate } from '../generate/index.ts';
import type {
  BlockId,
  BlockOption,
  BlockWish,
  GenerateResult,
  LedColour,
  OptionCatalog,
  SpeedPreset,
  SupplyId,
  Wish,
} from '../generate/index.ts';
import type { Parts } from '../types.ts';

export type MakeBlockDraft = {
  key: number;
  block: BlockId;
  ledCount: number;
  ledColours: LedColour[];
  speed: SpeedPreset;
};

export type MakeState = {
  supply: SupplyId;
  blocks: MakeBlockDraft[];
};

export type ValidationTarget =
  | { place: 'blocks' }
  | { place: 'supply'; blockKeys: number[] }
  | { place: 'block'; blockKey: number }
  | { place: 'general' };

export type MakeValidation =
  | { ok: true; wish: Wish; result: Extract<GenerateResult, { ok: true }> }
  | { ok: false; wish: Wish; error: string; target: ValidationTarget };

export const COLOUR_LABELS: Readonly<Record<LedColour, string>> = {
  red: 'Red',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  white: 'White',
};

export const SPEED_LABELS: Readonly<Record<SpeedPreset, string>> = {
  'very-slow': 'Very slow',
  slow: 'Slow',
  medium: 'Medium',
  fast: 'Fast',
  'very-fast': 'Very fast',
};

export function defaultDraftFor(option: BlockOption, key: number): MakeBlockDraft {
  const defaultCount =
    option.id === 'pico-leds' || option.id === 'pico-button-leds' || option.id === 'pico-knob-dimmer'
      ? 3
      : (option.ledCountRange?.min ?? 1);
  const count = option.ledCountRange
    ? Math.min(option.ledCountRange.max, Math.max(option.ledCountRange.min, defaultCount))
    : 1;
  return {
    key,
    block: option.id,
    ledCount: count,
    ledColours: Array.from({ length: count }, () => 'red' as LedColour),
    speed: 'medium',
  };
}

export function initialMakeState(catalog: OptionCatalog): MakeState {
  const first = catalog.blocks.find(block => block.id === 'ne555-blinker') ?? catalog.blocks[0];
  return {
    supply: 'usb-5v-limited',
    blocks: first ? [defaultDraftFor(first, 1)] : [],
  };
}

export function resizeBlockColours(draft: MakeBlockDraft, nextCount: number): MakeBlockDraft {
  const fill = draft.ledColours[draft.ledColours.length - 1] ?? 'red';
  const ledColours = Array.from({ length: nextCount }, (_, index) => draft.ledColours[index] ?? fill);
  return { ...draft, ledCount: nextCount, ledColours };
}

export function draftToBlockWish(draft: MakeBlockDraft, catalog: OptionCatalog): BlockWish {
  const option = catalog.blocks.find(item => item.id === draft.block);
  if (draft.block === 'ne555-blinker') {
    return {
      block: 'ne555-blinker',
      speed: draft.speed,
      ledCount: draft.ledCount,
      ledColours: draft.ledColours.slice(0, draft.ledCount),
    };
  }
  if (draft.block === 'led') {
    return {
      block: 'led',
      ledCount: draft.ledCount,
      ledColours: draft.ledColours.slice(0, draft.ledCount),
    };
  }
  if (draft.block === 'pico-leds') {
    return {
      block: 'pico-leds',
      ledCount: draft.ledCount,
      ledColours: draft.ledColours.slice(0, draft.ledCount),
    };
  }
  if (option?.supportsLedColour) {
    return { block: draft.block, ledCount: draft.ledCount, ledColours: draft.ledColours.slice(0, draft.ledCount) } as BlockWish;
  }
  return { block: draft.block } as BlockWish;
}

export function stateToWish(state: MakeState, catalog: OptionCatalog): Wish {
  return {
    supply: state.supply,
    blocks: state.blocks.map(draft => draftToBlockWish(draft, catalog)),
  };
}

/** Runs generate() and locates which choice caused a refusal so the sentence sits right beside it. */
export function validateMakeState(state: MakeState, catalog: OptionCatalog, parts?: Parts): MakeValidation {
  const wish = stateToWish(state, catalog);
  const full = generate(wish, parts);
  if (full.ok) {
    return { ok: true, wish, result: full };
  }

  if (state.blocks.length === 0) {
    return { ok: false, wish, error: full.error, target: { place: 'blocks' } };
  }

  const supplyIncompatibleKeys: number[] = [];
  for (const draft of state.blocks) {
    const singleWish = draftToBlockWish(draft, catalog);
    const single = generate({ supply: state.supply, blocks: [singleWish] }, parts);
    if (!single.ok) {
      const worksOnOtherSupply = catalog.supplies.some(
        supply => supply.id !== state.supply && generate({ supply: supply.id, blocks: [singleWish] }, parts).ok,
      );
      if (worksOnOtherSupply) {
        supplyIncompatibleKeys.push(draft.key);
      } else {
        return { ok: false, wish, error: single.error, target: { place: 'block', blockKey: draft.key } };
      }
    }
  }

  if (supplyIncompatibleKeys.length > 0) {
    return {
      ok: false,
      wish,
      error: full.error,
      target: { place: 'supply', blockKeys: supplyIncompatibleKeys },
    };
  }

  return { ok: false, wish, error: full.error, target: { place: 'general' } };
}
