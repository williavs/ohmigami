// 'hoop' style: a vertical brass ground ring standing on edge on a circular table foot ring,
// with the circuit suspended along its horizontal chord.
// Refuses wide hole-boards (such as Raspberry Pi Pico) or tall displays that would pierce the hoop.
import { basePartType } from '../../shelf/headers.ts';
import type { Parts, Spec, V3 } from '../../types.ts';
import type { FrameResult } from '../frame.ts';
import { FLOOR_Z_MM, polylinesClearContext, r3, segmentClearsContext, type StyleFrameContext, type StyleSuitability } from './types.ts';

const HOOP_EXTRA_MARGIN_MM = 7.0;
const MAX_HOOP_BOARD_SPAN_MM = 36.0;
const MAX_HOOP_CIRCUIT_SPAN_MM = 96.0;

export function checkHoopSuitability(spec: Spec, partsMeta: Parts): StyleSuitability {
  if (spec.parts.some(p => p.type === 'cell18650')) {
    return { ok: false, reason: 'Bare lithium cell cannot use an exposed ground hoop.' };
  }
  const hasGnd = spec.nets.some(n => /gnd|vss|0v/i.test(n.name) && n.pins.length >= 2);
  if (!hasGnd) {
    return { ok: false, reason: 'Needs a ground net with at least two pins to form the hoop.' };
  }

  for (const part of spec.parts) {
    const meta = partsMeta[part.type];
    if (!meta) continue;
    const spanX = meta.box[1] - meta.box[0];
    const spanY = meta.box[3] - meta.box[2];
    const maxPartSpan = Math.max(spanX, spanY);
    const label = part.label ?? meta.name ?? part.type;

    if (meta.display) {
      return { ok: false, reason: `Standing display (${label}) blocks the vertical hoop arch.` };
    }
    const baseType = basePartType(part.type);
    if (baseType === 'pico' || baseType === 'kc-pico-2-w' || (meta.exit_style === 'vertical' && maxPartSpan > MAX_HOOP_BOARD_SPAN_MM)) {
      return { ok: false, reason: `Wide board (${label}) runs through the hoop.` };
    }
    if (maxPartSpan > 45.0) {
      return { ok: false, reason: `Large part (${label}) is too big for a single vertical hoop.` };
    }
  }

  if (spec.parts.length >= 2) {
    const xs = spec.parts.map(p => p.pos[0]);
    const ys = spec.parts.map(p => p.pos[1]);
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (span > MAX_HOOP_CIRCUIT_SPAN_MM && Boolean(spec.config?.placed)) {
      return { ok: false, reason: 'Parts are spread too wide for a balanced vertical hoop.' };
    }
  }

  return { ok: true };
}

export function buildHoopFrame(ctx: StyleFrameContext): FrameResult {
  const chordZ = r3(Math.max(FLOOR_Z_MM + 3.5, ctx.planesMm[1] - 2.0));
  const leftX = r3(ctx.x0Mm - HOOP_EXTRA_MARGIN_MM);
  const rightX = r3(ctx.x1Mm + HOOP_EXTRA_MARGIN_MM);
  const midX = r3((leftX + rightX) * 0.5);
  const radius = r3(Math.max(22.0, (rightX - leftX) * 0.5, ctx.maxSolidZ - chordZ + 8.0));
  const actualLeftX = r3(midX - radius);
  const actualRightX = r3(midX + radius);

  // Pick a Y plane for the vertical hoop + chord that clears all part bodies and foreign legs!
  // Try spineYMm first (circuit sits right on the hoop chord!), then step cleanly to front/back edge if a tall body sits on spineYMm.
  const yCandidates = [
    ctx.spineYMm,
    ctx.spineYMm - 5.0,
    ctx.spineYMm + 5.0,
    r3(ctx.y0Mm - 2.0),
    r3(ctx.y1Mm + 2.0),
    r3(ctx.y0Mm - 6.0),
    r3(ctx.y1Mm + 6.0),
  ];

  const dropToFloor = Math.min(radius * 0.85, Math.max(1.5, chordZ - FLOOR_Z_MM));
  const openBelowRad = Math.asin(dropToFloor / radius); // angle below horizontal where hoop touches FLOOR_Z_MM!
  const footSpanHalfX = r3(Math.sqrt(Math.max(16, radius * radius - dropToFloor * dropToFloor)));
  const baseRingRadius = r3(Math.max(11.0, Math.min(footSpanHalfX, radius * 0.42)));

  const buildRingAtY = (hoopY: number): { chord: V3[]; arch: V3[]; footRing: V3[]; struts: V3[][]; joints: V3[] } => {
    const chord: V3[] = [[actualLeftX, hoopY, chordZ], [actualRightX, hoopY, chordZ]];
    // Arch runs from right floor foot (-openBelowRad) up through right chord (0), top (pi/2), left chord (pi), to left floor foot (pi + openBelowRad)!
    // Ensure exact vertices at theta = 0 (actualRightX) and theta = pi (actualLeftX) so chord & arch weld to 0.000 mm!
    const arch: V3[] = [];
    const lowerSteps = 4;
    const upperSteps = 28;
    for (let i = 0; i <= lowerSteps; i++) {
      const a = -openBelowRad + (openBelowRad * i) / lowerSteps;
      arch.push([r3(midX + Math.cos(a) * radius), hoopY, r3(chordZ + Math.sin(a) * radius)]);
    }
    for (let i = 1; i <= upperSteps; i++) {
      const a = (Math.PI * i) / upperSteps;
      arch.push([r3(midX + Math.cos(a) * radius), hoopY, r3(chordZ + Math.sin(a) * radius)]);
    }
    for (let i = 1; i <= lowerSteps; i++) {
      const a = Math.PI + (openBelowRad * i) / lowerSteps;
      arch.push([r3(midX + Math.cos(a) * radius), hoopY, r3(chordZ + Math.sin(a) * radius)]);
    }
    // Snap exact floor Z on both ends and exact chord endpoints
    const rightFoot: V3 = [r3(midX + footSpanHalfX), hoopY, FLOOR_Z_MM];
    const leftFoot: V3 = [r3(midX - footSpanHalfX), hoopY, FLOOR_Z_MM];
    arch[0] = rightFoot;
    arch[lowerSteps] = [actualRightX, hoopY, chordZ];
    arch[lowerSteps + upperSteps] = [actualLeftX, hoopY, chordZ];
    arch[arch.length - 1] = leftFoot;

    // Circular table foot ring at FLOOR_Z_MM (24 steps => indices 0 and 12 lie on y = hoopY!)
    const footRing: V3[] = [];
    const ringSteps = 24;
    for (let i = 0; i <= ringSteps; i++) {
      const t = (2 * Math.PI * i) / ringSteps;
      footRing.push([r3(midX + Math.cos(t) * baseRingRadius), r3(hoopY + Math.sin(t) * baseRingRadius), FLOOR_Z_MM]);
    }
    const ringRight = footRing[0];
    const ringLeft = footRing[ringSteps / 2];
    const struts: V3[][] = [
      [leftFoot, ringLeft],
      [rightFoot, ringRight],
    ];
    const joints: V3[] = [
      [actualLeftX, hoopY, chordZ],
      [actualRightX, hoopY, chordZ],
      leftFoot,
      rightFoot,
      ringLeft,
      ringRight,
    ];
    return { chord, arch, footRing, struts, joints };
  };

  let chosenY = ctx.spineYMm;
  let built = buildRingAtY(chosenY);
  for (const candY of yCandidates) {
    const cand = buildRingAtY(candY);
    if (
      segmentClearsContext(cand.chord[0], cand.chord[1], ctx.wireRadiusMm, ctx.minMetalGapMm, ctx.obbs, ctx.foreignLegs, ctx.supportSegments) &&
      polylinesClearContext([cand.arch], ctx.wireRadiusMm, ctx.minMetalGapMm, ctx.obbs, ctx.foreignLegs, ctx.supportSegments)
    ) {
      chosenY = candY;
      built = cand;
      break;
    }
  }

  const allPaths: V3[][] = [built.chord, built.arch, built.footRing, ...built.struts];
  return {
    frameNetIndex: ctx.frameNetIndex,
    planesMm: ctx.planesMm,
    params: {
      style: 'hoop',
      x0Mm: actualLeftX,
      x1Mm: actualRightX,
      y0Mm: ctx.y0Mm,
      y1Mm: ctx.y1Mm,
      spineYMm: chosenY,
      spineZMm: chordZ,
      archHalfWidthMm: baseRingRadius,
      planesMm: ctx.planesMm,
    },
    rawPaths: allPaths,
    finalPaths: allPaths,
    connectSegments: [[built.chord[0], built.chord[1]]],
    joints: built.joints,
  };
}
