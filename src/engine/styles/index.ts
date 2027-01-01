// Registry of all sculptural wire styles, their human labels, and per-circuit suitability checks.
import type { Parts, RouterStyle, Spec } from '../../types.ts';
import { buildBoxFrame, checkBoxSuitability } from './box.ts';
import { buildCompactFrame, checkCompactSuitability } from './compact.ts';
import { buildHoopFrame, checkHoopSuitability } from './hoop.ts';
import {
  buildLighthouseFrame,
  checkLighthouseSuitability,
  groundedLedPartIds,
  LIGHTHOUSE_MAST_LIFTS_MM,
} from './lighthouse.ts';
import type { StyleOptionInfo, StyleSuitability } from './types.ts';

export {
  buildBoxFrame,
  buildCompactFrame,
  buildHoopFrame,
  buildLighthouseFrame,
  groundedLedPartIds,
  LIGHTHOUSE_MAST_LIFTS_MM,
  type StyleOptionInfo,
  type StyleSuitability,
};

export const STYLE_OPTIONS: readonly StyleOptionInfo[] = [
  { id: 'minimal', label: 'Spine', description: 'One ground spine between two end arches.', bendRadiusMm: 2.5 },
  { id: 'arcs', label: 'Frame', description: 'A wide rounded ground ring on the table.', bendRadiusMm: 7.0 },
  { id: 'hoop', label: 'Hoop', description: 'A vertical ground ring on edge; the circuit is its chord.', bendRadiusMm: 2.5 },
  { id: 'lighthouse', label: 'Lighthouse', description: 'Each grounded LED lifted on its own brass lattice mast.', bendRadiusMm: 2.5 },
  { id: 'compact', label: 'Compact', description: 'Tight layered routing directly underneath for the smallest footprint.', bendRadiusMm: 1.5 },
  { id: 'box', label: 'Box', description: 'Self-contained wire cube carrying ground and plus around the circuit.', bendRadiusMm: 3.0 },
];

export const ALL_ROUTER_STYLES: readonly RouterStyle[] = STYLE_OPTIONS.map(s => s.id);

export function isRouterStyle(value: unknown): value is RouterStyle {
  return typeof value === 'string' && ALL_ROUTER_STYLES.includes(value as RouterStyle);
}

export function styleSuitability(spec: Spec, partsMeta: Parts, style: RouterStyle): StyleSuitability {
  if (spec.parts.some(p => p.type === 'cell18650')) {
    return { ok: false, reason: 'Bare lithium cell cannot use an exposed ground frame.' };
  }
  if (spec.kinetic && style !== 'minimal') {
    return { ok: false, reason: 'Moving sculptures have their own brass structure; use Spine for the circuit wires.' };
  }
  switch (style) {
    case 'minimal':
    case 'arcs': {
      const hasGnd = spec.nets.some(n => /gnd|vss|0v/i.test(n.name) && n.pins.length >= 2);
      return hasGnd ? { ok: true } : { ok: false, reason: 'Needs a ground net with at least two pins.' };
    }
    case 'hoop':
      return checkHoopSuitability(spec, partsMeta);
    case 'lighthouse':
      return checkLighthouseSuitability(spec, partsMeta);
    case 'compact':
      return checkCompactSuitability(spec, partsMeta);
    case 'box':
      return checkBoxSuitability(spec, partsMeta);
  }
}
