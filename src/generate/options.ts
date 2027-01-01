import type { Parts } from '../types.ts';
import type { BlockId, BlockOption, LedColour, MissingBlock, OptionCatalog, SpeedPreset } from './types.ts';
import { UNPROVEN_PARTS } from '../checks/unproven.ts';
import { BLOCK_DEFINITIONS } from './blocks.ts';
import { missingPartTypes } from './parts.ts';
import {
  LED_FORWARD_VOLTAGE,
  MAX_555_HZ,
  MIN_555_HZ,
  SPEED_PRESETS_HZ,
  SUPPLIES,
} from './values.ts';

/** Circuits that work on paper but would break in the hand. A block leaves this list when test/make.ts proves its control holds a firm push. */
const HELD_BACK: Partial<Record<BlockId, string>> = {};

/**
 * Lists all selectable options for generating a circuit spec.
 * Blocks with an unproven part, and blocks requiring part types absent from `parts` (or public/parts/index.json) are left out and reported.
 */
export function listOptions(parts?: Parts): OptionCatalog {
  const blocks: BlockOption[] = [];
  const missingBlocks: MissingBlock[] = [];

  for (const definition of BLOCK_DEFINITIONS) {
    const missing = missingPartTypes(definition.requiredPartTypes, parts);
    const unproven = definition.requiredPartTypes.filter(type => UNPROVEN_PARTS[type]);
    const heldBack = HELD_BACK[definition.id];
    if (heldBack) {
      missingBlocks.push({ block: definition.id, missingPartTypes: [], reason: `Left out "${definition.id}": ${heldBack}.` });
    } else if (unproven.length > 0) {
      missingBlocks.push({
        block: definition.id,
        missingPartTypes: unproven,
        reason: `Left out "${definition.id}": ${unproven.map(type => `${type}, ${UNPROVEN_PARTS[type]}`).join('; ')}.`,
      });
    } else if (missing.length > 0) {
      missingBlocks.push({
        block: definition.id,
        missingPartTypes: missing,
        reason: `Left out "${definition.id}" because public/parts is missing: ${missing.join(', ')}.`,
      });
    } else {
      blocks.push(definition);
    }
  }

  const ledColours = (Object.entries(LED_FORWARD_VOLTAGE) as [LedColour, number][]).map(
    ([id, forwardVoltageV]) => ({ id, forwardVoltageV }),
  );

  const presets = (Object.entries(SPEED_PRESETS_HZ) as [SpeedPreset, number][]).map(
    ([id, hz]) => ({ id, hz }),
  );

  return {
    blocks,
    missingBlocks,
    ledColours,
    speeds: {
      presets,
      minHz: MIN_555_HZ,
      maxHz: MAX_555_HZ,
    },
    supplies: Object.values(SUPPLIES),
  };
}
