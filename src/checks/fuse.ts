// Single source of truth for a piece's fast TR5 fuse rating, PTC polyfuse rating, and switch rating.
import type { Spec, SpecPart } from '../types.ts';

export const SLIDE_SWITCH_RATING_MA = 500;
export const FAST_TR5_DEFAULT_MA = 500;

export const PTC_PART_RATING_MA: Readonly<Record<string, number>> = {
  'kc-ptc-0zre0025ff': 250,
  'kc-ptc-0zre0055ff': 550,
};

export function ptcRatingMa(part: Pick<SpecPart, 'type' | 'label'>): number | null {
  if (part.type in PTC_PART_RATING_MA) return PTC_PART_RATING_MA[part.type];
  if (part.type.includes('polyfuse') || part.type.includes('ptc')) {
    const match = /\b(\d+)\s*mA\b/i.exec(part.label ?? '');
    return match ? Number(match[1]) : 250;
  }
  return null;
}

/**
 * Single fast TR5 fuse value (mA) for a piece, sized for its currents and wire:
 * 500 mA matches 1.0+ mm brass, 24 AWG sleeved leads, 500 mA slide switch,
 * USB 2.0 500 mA ports, N20 motor stall (~300-420 mA), and PowerBoost 1000C cell input.
 */
export function pieceFastFuseMa(spec: Spec): number {
  const tr5 = spec.parts.find(part => part.type.startsWith('kc-fuseholder-'));
  const labelMa = tr5 ? /\b(\d+)\s*mA\b/i.exec(tr5.label ?? '') : null;
  const needs500 =
    Boolean(spec.kinetic) ||
    spec.parts.some(
      part =>
        part.type === 'n20-gearmotor' ||
        part.type === 'af-711-dc-toy-motor' ||
        part.type === 'af-1143-micro-servo' ||
        part.type === 'af-2465-powerboost-1000c' ||
        part.type === 'charger' ||
        part.type === 'af-5646-neopixel-5x5',
    );
  if (labelMa) {
    const parsed = Number(labelMa[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return needs500 ? Math.max(FAST_TR5_DEFAULT_MA, parsed) : parsed;
    }
  }
  return FAST_TR5_DEFAULT_MA;
}

export function fastFusePhrase(spec: Spec): string {
  return `${pieceFastFuseMa(spec)} mA fast TR5 fuse`;
}
