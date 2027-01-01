// 'box' style (self-contained wire cube): outer vertical columns and bottom perimeter carry ground,
// and the upper crown frame carries plus (or closes the ground cube when no plus bus exists),
// holding the entire circuit cleanly inside the cube.
import type { Parts, Spec, V3 } from '../../types.ts';
import type { FrameResult, FrameSegment } from '../frame.ts';
import { segmentMinDist3 } from '../obb.ts';
import {
  FLOOR_Z_MM,
  polylinesClearContext,
  r3,
  roundOpenCorners,
  type StyleFrameContext,
  type StylePlusFrame,
  type StyleSuitability,
} from './types.ts';

const BOX_CORNER_RADIUS_MM = 3.0;
/** Inset + height keep the upper plus crown >= 8 mm surface-to-surface from ground portals (hypot(6.6, 6.6) - 1.0 = 8.33 mm). */
const PLUS_INSET_MM = 6.6;
const PLUS_ABOVE_GND_MM = 6.6;
const PLUS_Y_INSET_MM = 3.2;
const NEIGHBOUR_PIN_MM = 3;

export function checkBoxSuitability(spec: Spec, partsMeta: Parts): StyleSuitability {
  if (spec.parts.some(p => p.type === 'cell18650')) {
    return { ok: false, reason: 'Bare lithium cell cannot use an exposed ground cube.' };
  }
  const hasGnd = spec.nets.some(n => /gnd|vss|0v/i.test(n.name) && n.pins.length >= 2);
  if (!hasGnd) {
    return { ok: false, reason: 'Needs a ground net to form the outer structural wire cube.' };
  }
  for (const p of spec.parts) {
    const m = partsMeta[p.type];
    if (m?.display && (m.box[1] - m.box[0] > 45 || m.box[3] - m.box[2] > 45)) {
      return { ok: false, reason: `Large screen (${p.label ?? p.id}) would be blocked by the front cube rail.` };
    }
  }
  // A board standing on edge lets its wires out on one side only, so neighbouring plus and ground pins would share the way to the cube.
  const pinsOf = (isWanted: (net: Spec['nets'][number]) => boolean) => spec.nets.filter(isWanted).flatMap(net => net.pins);
  const groundPins = pinsOf(net => /gnd|vss|0v/i.test(net.name));
  const plusPins = pinsOf(net => /^(v\d|vcc|vdd|vbat|vin|3v3|5v|\+)/i.test(net.name));
  for (const part of spec.parts) {
    const meta = partsMeta[part.type];
    if (meta?.exit_style !== 'vertical' || Math.abs(part.rot?.[0] ?? 0) !== 90) continue;
    const tipsOf = (pins: [string, string][]) => pins.filter(([id]) => id === part.id).flatMap(([, pin]) => meta.pins.filter(([name]) => name === pin).map(([, tip]) => tip));
    if (tipsOf(plusPins).some(plus => tipsOf(groundPins).some(ground => Math.hypot(plus[0] - ground[0], plus[1] - ground[1], plus[2] - ground[2]) < NEIGHBOUR_PIN_MM))) {
      return { ok: false, reason: `Plus and ground leave ${part.label ?? part.id} side by side and would run too close in a cube.` };
    }
  }
  return { ok: true };
}

export function buildBoxFrame(ctx: StyleFrameContext): FrameResult {
  const zBot = r3(FLOOR_Z_MM + ctx.wireRadiusMm);
  const zGndTop = r3(Math.max(12.0, ctx.maxSolidZ + 4.0));
  const zPlusTop = r3(zGndTop + PLUS_ABOVE_GND_MM);

  let x0Mm = r3(ctx.x0Mm - 2.0);
  let x1Mm = r3(ctx.x1Mm + 2.0);
  let y0Mm = r3(ctx.y0Mm - 2.0);
  let y1Mm = r3(ctx.y1Mm + 2.0);

  const buildGndPolys = (x0: number, x1: number, y0: number, y1: number): V3[][] => {
    const botRing: V3[] = [
      [x0, y0, zBot],
      [x1, y0, zBot],
      [x1, y1, zBot],
      [x0, y1, zBot],
      [x0, y0, zBot],
    ];
    const leftPortal: V3[] = [
      [x0, y0, FLOOR_Z_MM],
      [x0, y0, zBot],
      [x0, y0, zGndTop],
      [x0, y1, zGndTop],
      [x0, y1, zBot],
      [x0, y1, FLOOR_Z_MM],
    ];
    const rightPortal: V3[] = [
      [x1, y0, FLOOR_Z_MM],
      [x1, y0, zBot],
      [x1, y0, zGndTop],
      [x1, y1, zGndTop],
      [x1, y1, zBot],
      [x1, y1, FLOOR_Z_MM],
    ];
    if (ctx.plusNetIndex < 0) {
      // No plus net: complete the upper cube frame on ground at the exact rounded-portal shoulder vertices!
      const shoulderTrim = Math.min(BOX_CORNER_RADIUS_MM, (x1 - x0) * 0.3, (y1 - y0) * 0.3);
      return [
        botRing,
        leftPortal,
        rightPortal,
        [[x0, r3(y0 + shoulderTrim), zGndTop], [x1, r3(y0 + shoulderTrim), zGndTop]],
        [[x0, r3(y1 - shoulderTrim), zGndTop], [x1, r3(y1 - shoulderTrim), zGndTop]],
      ];
    }
    return [botRing, leftPortal, rightPortal];
  };

  for (let attempt = 0; attempt < 5; attempt++) {
    const polys = buildGndPolys(x0Mm, x1Mm, y0Mm, y1Mm);
    if (polylinesClearContext(polys, ctx.wireRadiusMm, ctx.minMetalGapMm, ctx.obbs, ctx.foreignLegs, ctx.supportSegments)) {
      break;
    }
    x0Mm = r3(x0Mm - 3.0);
    x1Mm = r3(x1Mm + 3.0);
    y0Mm = r3(y0Mm - 3.0);
    y1Mm = r3(y1Mm + 3.0);
  }

  const trim = Math.min(BOX_CORNER_RADIUS_MM, (x1Mm - x0Mm) * 0.3, (y1Mm - y0Mm) * 0.3);
  const rawGnd = buildGndPolys(x0Mm, x1Mm, y0Mm, y1Mm);
  // Keep bottom ring corners exact at (x0/x1, y0/y1, zBot) so they weld at 0.000 mm onto the 4 vertical cube posts;
  // round only the upper portal corners (indices 2 and 3 of leftPortal/rightPortal)!
  const roundPortalTop = (portal: V3[]): V3[] => [
    portal[0],
    portal[1],
    ...roundOpenCorners([portal[1], portal[2], portal[3], portal[4]], trim, 4).slice(1, -1),
    portal[4],
    portal[5],
  ];
  const finalGnd: V3[][] = [
    rawGnd[0],
    roundPortalTop(rawGnd[1]),
    roundPortalTop(rawGnd[2]),
    ...rawGnd.slice(3),
  ];

  const connectSegments: [V3, V3][] = [
    [[x0Mm, y0Mm, zBot], [x1Mm, y0Mm, zBot]],
    [[x1Mm, y0Mm, zBot], [x1Mm, y1Mm, zBot]],
    [[x1Mm, y1Mm, zBot], [x0Mm, y1Mm, zBot]],
    [[x0Mm, y1Mm, zBot], [x0Mm, y0Mm, zBot]],
  ];
  const joints: V3[] = [
    [x0Mm, y0Mm, FLOOR_Z_MM],
    [x1Mm, y0Mm, FLOOR_Z_MM],
    [x1Mm, y1Mm, FLOOR_Z_MM],
    [x0Mm, y1Mm, FLOOR_Z_MM],
    [x0Mm, y0Mm, zBot],
    [x1Mm, y0Mm, zBot],
    [x1Mm, y1Mm, zBot],
    [x0Mm, y1Mm, zBot],
  ];

  // Build the upper RED PLUS crown along the top of the cube when a plus net is present!
  let plusFrame: StylePlusFrame | undefined;
  if (ctx.plusNetIndex >= 0 && x1Mm - x0Mm > PLUS_INSET_MM * 2 + 8.0) {
    const px0 = r3(x0Mm + PLUS_INSET_MM);
    const px1 = r3(x1Mm - PLUS_INSET_MM);
    const pyInset = y1Mm - y0Mm > PLUS_Y_INSET_MM * 2 + 12.0 ? PLUS_Y_INSET_MM : 0;
    const py0 = r3(y0Mm + pyInset);
    const py1 = r3(y1Mm - pyInset);
    const plusRawU: V3[] = [
      [px0, py0, zPlusTop],
      [px1, py0, zPlusTop],
      [px1, py1, zPlusTop],
      [px0, py1, zPlusTop],
      [px0, py0, zPlusTop],
    ];
    // Verify plus crown clears all OBBs, foreign legs, and ground portals
    const gndSegs: FrameSegment[] = [];
    for (const poly of rawGnd) {
      for (let i = 0; i < poly.length - 1; i++) {
        gndSegs.push({ start: poly[i], end: poly[i + 1], radiusMm: ctx.wireRadiusMm });
      }
    }
    let clearsGnd = true;
    for (let i = 0; i < plusRawU.length - 1; i++) {
      const a = plusRawU[i], b = plusRawU[i + 1];
      for (const gs of gndSegs) {
        const d = segmentMinDist3(a[0], a[1], a[2], b[0], b[1], b[2], gs.start[0], gs.start[1], gs.start[2], gs.end[0], gs.end[1], gs.end[2]);
        if (d - ctx.wireRadiusMm - gs.radiusMm < ctx.minMetalGapMm) {
          clearsGnd = false;
          break;
        }
      }
    }
    if (
      clearsGnd &&
      polylinesClearContext([plusRawU], ctx.wireRadiusMm, ctx.minMetalGapMm, ctx.obbs, ctx.plusForeignLegs, ctx.supportSegments)
    ) {
      const pTrim = Math.min(BOX_CORNER_RADIUS_MM, (px1 - px0) * 0.3, (py1 - py0) * 0.3);
      plusFrame = {
        netIndex: ctx.plusNetIndex,
        rawPaths: [plusRawU],
        finalPaths: [roundOpenCorners(plusRawU, pTrim, 5)],
        connectSegments: [
          [[px0, py0, zPlusTop], [r3(px1 - pTrim), py0, zPlusTop]],
          [[px1, r3(py0 + pTrim), zPlusTop], [px1, r3(py1 - pTrim), zPlusTop]],
          [[r3(px1 - pTrim), py1, zPlusTop], [px0, py1, zPlusTop]],
        ],
        joints: [],
      };
    }
  }

  return {
    frameNetIndex: ctx.frameNetIndex,
    planesMm: ctx.planesMm,
    params: {
      style: 'box',
      x0Mm, x1Mm, y0Mm, y1Mm,
      spineYMm: ctx.spineYMm,
      spineZMm: zBot,
      archHalfWidthMm: ctx.archHalfWidthMm,
      planesMm: ctx.planesMm,
    },
    rawPaths: rawGnd,
    finalPaths: finalGnd,
    connectSegments,
    joints,
    ...(plusFrame ? { plusFrame } : {}),
  };
}
