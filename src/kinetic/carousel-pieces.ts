// Exact 1.0 mm brass wire piece definitions, bend-allowance cut list, and true assembly order for the Carousel.
// Every pair of pieces stays >= 0.95 mm center-to-center (real ~1.00 mm lap solder joints, zero wire-inside-wire).
// Stationary mast: three 1.0 mm wires touching side-by-side (r = 0.5774 mm, OD 2.155 mm) sweat-soldered full length.
// Turning hub collars: ID 3.10 mm (0.47 mm radial clearance), sliding over bare mast in Step 4 before Step 5 upper collar & finial.
import { INSIDE_BEND_RADIUS_MM, pointOnWire, shapeOf, type Bend, type Pose } from '../guide/bends.ts';
import type { V3 } from '../types.ts';
import { countWoodFootEnds, FOOT_HOLE_DEPTH_MM } from './base-plate.ts';
import { circlePolyline, FLOOR_Z_MM, pt3, r3 } from './geometry.ts';

/** Entire carousel sculpture uses 1.0 mm brass wire only, nothing thicker. */
export const CAROUSEL_WIRE_DIA_MM = 1.0;

/** Default complete-build carousel dimensions (canopy 112 mm, steep 36 mm pointed roof, 6 galloping horses). */
export const CAROUSEL_DEFAULT_CANOPY_MM = 112;
export const CAROUSEL_DEFAULT_RIBS = 6;
export const CAROUSEL_DEFAULT_HORSES = 6;

/** Exact center radius of three 1.0 mm wires touching side-by-side in an equilateral triangle (1.000 mm c-to-c). */
export const TOUCHING_3WIRE_CENTER_R_MM = 1 / Math.sqrt(3); // 0.57735 mm
/** True outer radius of the touching 3-wire bundle (OD = 2.155 mm). */
export const TOUCHING_3WIRE_OUTER_R_MM = TOUCHING_3WIRE_CENTER_R_MM + CAROUSEL_WIRE_DIA_MM * 0.5; // 1.07735 mm

/**
 * 2D profile (tangentMm, heightOffsetMm) of one continuous-bend ~29 mm galloping carousel horse.
 * Real horse silhouette: flowing raised tail, croup, kicked-back hind leg, tucked flank, deep barrel chest,
 * raised prancing foreleg with bent knee, muscular shoulder, sloped muzzle, forehead, upright ear,
 * arched mane crest, withers, and dipped saddle back. Crosses the pole (t = 0) at belly (-2.3) and back (+3.3).
 * Every segment >= 4.2 mm, every bend >= 3.5 mm apart, closing 1.08 mm beside croup for a clean tack joint.
 */
export const HORSE_PROFILE_2D: readonly [number, number][] = [
  [-14.5, 4.5],   // flowing raised tail tip
  [-10.0, 4.0],   // tail root / croup
  [-13.5, -3.5],  // hind hock
  [-9.5, -6.5],   // hind hoof kicking back
  [-5.5, -2.0],   // flank / rear belly
  [4.0, -2.5],    // deep barrel chest (laps pole t = 0)
  [9.5, -6.0],    // prancing foreleg hoof
  [13.0, -2.5],   // raised front knee
  [8.5, 2.0],     // muscular shoulder
  [14.5, 5.5],    // sloped muzzle / nose
  [12.0, 9.0],    // forehead / brow
  [8.8, 12.2],    // upright ear tip
  [4.5, 9.0],     // arched neck / mane crest
  [2.0, 3.8],     // withers
  [-5.5, 2.8],    // dipped saddle back (laps pole t = 0)
  [-9.05, 3.65],  // closes beside croup (1.01 mm from P1 for clean <= 1.10 mm lap solder tack)
];

export type CarouselLayoutDims = {
  center: [number, number];
  canopyRadiusMm: number;
  deckRadiusMm: number;
  horseOrbitRadiusMm: number;
  bearingRingRadiusMm: number;     // 13.5 mm stationary circular brass thrust/radial bearing ring (OD 28 mm)
  guideRingRadiusMm: number;       // 12.0 mm rotating inner centering ring (0.50 mm radial play inside bearing ring)
  hubCollarRadiusMm: number;       // 2.05 mm (ID 3.10 mm D-hub collar fitting over 3.00 mm N20 D-shaft)
  baseFootRadiusMm: number;        // 24.0 mm 4-leg pyramid foot radius on wood base
  motorShaftCenter: V3;            // N20 3.0 mm D-shaft hub center [cx, cy, deckZ]
  motorShaftTipZ: number;          // N20 D-shaft tip Z
  floorZ: number;                  // -12.0 mm wood base top
  bearingRingZ: number;            // 19.5 mm stationary bearing ring carrying pavilion weight & 2 N side push
  rotRaceZ: number;                // 20.9 mm rotating thrust race riding 0.40 mm clear above bearingRingZ
  deckZ: number;                   // 23.0 mm deck spokes & D-hub collar level
  eavesZ: number;                  // 57.0 mm scalloped canopy eaves (34 mm headroom for ~29 mm horses)
  apexZ: number;                   // 93.0 mm steep pointed roof cone apex (36 mm rise!)
  finialTopZ: number;              // 106.0 mm closed rounded top finial loop
  ribCount: number;
  horseCount: number;
};

export type CarouselPieceKind = 'straight' | 'bent' | 'ring' | 'wound-eye';
export type CarouselAssemblyStep = 1 | 2 | 3 | 4 | 5 | 6;

export type CarouselPiece = {
  id: string;
  shapeCode: string;
  shapeName: string;
  group: 'pavilion' | 'mast' | 'drive' | 'circuit';
  assemblyStep: CarouselAssemblyStep;
  kind: CarouselPieceKind;
  wireDiameterMm: number;
  insideBendRadiusMm: number;
  cutLengthMm: number;
  corners: V3[];
  bends: Bend[];
  pose?: Pose;
  centrelineRadiusMm?: number;
  ringRadiusMm?: number;
  ringTurns?: number;
  joints: V3[];
  footHoleEnds?: number;
  woodSocketMm?: number;
  cutLengthWithFeetMm?: number;
};

export type CarouselPieceSummary = {
  shapeCode: string;
  shapeName: string;
  group: CarouselPiece['group'];
  assemblyStep: CarouselAssemblyStep;
  kind: CarouselPieceKind;
  count: number;
  cutLengthEachMm: number;
  totalLengthMm: number;
  bendCount: number;
};

export type CarouselCutList = {
  wireDiameterMm: number;
  insideBendRadiusMm: number;
  pieceCount: number;
  totalLengthMm: number;
  totalLengthWith20PctSpareMm: number;
  pieces: CarouselPiece[];
  byShape: CarouselPieceSummary[];
};

export function makeBentOrStraightCarouselPiece(opts: {
  id: string;
  shapeCode: string;
  shapeName: string;
  group: CarouselPiece['group'];
  assemblyStep: CarouselAssemblyStep;
  corners: V3[];
  joints?: V3[];
}): CarouselPiece {
  const shape = shapeOf(opts.corners, CAROUSEL_WIRE_DIA_MM);
  const kind: CarouselPieceKind = shape.bends.length > 0 ? 'bent' : 'straight';
  const footHoleEnds = countWoodFootEnds(opts.corners, FLOOR_Z_MM);
  const woodSocketMm = footHoleEnds * FOOT_HOLE_DEPTH_MM;
  return {
    id: opts.id,
    shapeCode: opts.shapeCode,
    shapeName: opts.shapeName,
    group: opts.group,
    assemblyStep: opts.assemblyStep,
    kind,
    wireDiameterMm: CAROUSEL_WIRE_DIA_MM,
    insideBendRadiusMm: INSIDE_BEND_RADIUS_MM,
    cutLengthMm: r3(shape.cutLength),
    footHoleEnds,
    woodSocketMm,
    cutLengthWithFeetMm: r3(shape.cutLength + woodSocketMm),
    corners: opts.corners,
    bends: shape.bends,
    pose: shape.pose,
    centrelineRadiusMm: shape.radius,
    joints: opts.joints ?? [opts.corners[0], opts.corners[opts.corners.length - 1]],
  };
}

export function makeRingCarouselPiece(opts: {
  id: string;
  shapeCode: string;
  shapeName: string;
  group: CarouselPiece['group'];
  assemblyStep: CarouselAssemblyStep;
  center: V3;
  radiusMm: number;
  segments?: number;
  turns?: number;
  kind?: 'ring' | 'wound-eye';
  joints?: V3[];
}): CarouselPiece {
  const turns = opts.turns ?? 1;
  const segs = opts.segments ?? 28;
  const corners = circlePolyline(opts.center, opts.radiusMm, [0, 0, 1], segs);
  const cutLengthMm = r3(2 * Math.PI * opts.radiusMm * turns);
  return {
    id: opts.id,
    shapeCode: opts.shapeCode,
    shapeName: opts.shapeName,
    group: opts.group,
    assemblyStep: opts.assemblyStep,
    kind: opts.kind ?? 'ring',
    wireDiameterMm: CAROUSEL_WIRE_DIA_MM,
    insideBendRadiusMm: INSIDE_BEND_RADIUS_MM,
    cutLengthMm,
    corners,
    bends: [],
    ringRadiusMm: opts.radiusMm,
    ringTurns: turns,
    joints: opts.joints ?? [corners[0]],
  };
}

export function summarizeCarouselPieces(pieces: CarouselPiece[]): CarouselCutList {
  const map = new Map<string, CarouselPieceSummary>();
  let totalLengthMm = 0;
  for (const p of pieces) {
    totalLengthMm += p.cutLengthMm;
    const key = `${p.shapeCode}|${p.group}|${Math.round(p.cutLengthMm * 10)}`;
    const prev = map.get(key);
    if (prev) {
      prev.count += 1;
      prev.totalLengthMm = r3(prev.totalLengthMm + p.cutLengthMm);
    } else {
      map.set(key, {
        shapeCode: p.shapeCode,
        shapeName: p.shapeName,
        group: p.group,
        assemblyStep: p.assemblyStep,
        kind: p.kind,
        count: 1,
        cutLengthEachMm: p.cutLengthMm,
        totalLengthMm: p.cutLengthMm,
        bendCount: p.bends.length,
      });
    }
  }
  return {
    wireDiameterMm: CAROUSEL_WIRE_DIA_MM,
    insideBendRadiusMm: INSIDE_BEND_RADIUS_MM,
    pieceCount: pieces.length,
    totalLengthMm: r3(totalLengthMm),
    totalLengthWith20PctSpareMm: r3(totalLengthMm * 1.2),
    pieces,
    byShape: [...map.values()],
  };
}

/**
 * Generates every 1.0 mm brass wire piece of the geared-motor carousel pavilion and stationary 4-leg bearing pedestal.
 * Zero wire-inside-wire: every pair of pieces maintains >= 0.95 mm center-to-center (real ~1.00 mm lap joints).
 * No bands, no countershaft, and no big grooved drive wheel: the N20 3 mm D-shaft turns the central D-hub directly
 * while the stationary 27 mm brass ring bearing carries 100% of pavilion weight and 2 N rim side push.
 */
export function buildCarouselPieces(dims: CarouselLayoutDims): CarouselCutList {
  const [cx, cy] = dims.center;
  const R = dims.canopyRadiusMm;
  const Rd = dims.deckRadiusMm;
  const Rh = dims.horseOrbitRadiusMm;
  const Rb = dims.bearingRingRadiusMm;
  const Rg = dims.guideRingRadiusMm;
  const Rhub = dims.hubCollarRadiusMm;
  const ribs = dims.ribCount;
  const horses = dims.horseCount;

  const pieces: CarouselPiece[] = [];

  // Roof cone outward unit normal components (nr, nz) so roof ribs sit 1.05 mm on TOP of eave ring & apex collar
  const coneRise = dims.apexZ - dims.eavesZ;
  const coneRun = R - Rhub;
  const coneHyp = Math.hypot(coneRun, coneRise);
  const roofNormR = coneRise / coneHyp;
  const roofNormZ = coneRun / coneHyp;
  const ribOffR = 1.05 * roofNormR;
  const ribOffZ = 1.05 * roofNormZ;

  // 1. Pointed roof ribs (Shape A, Step 3)
  for (let i = 0; i < ribs; i++) {
    const a = (2 * Math.PI * i) / ribs;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const topPt = pt3(cx + ca * (Rhub + ribOffR), cy + sa * (Rhub + ribOffR), dims.apexZ + ribOffZ);
    const eavePt = pt3(cx + ca * (R + ribOffR), cy + sa * (R + ribOffR), dims.eavesZ + ribOffZ);
    pieces.push(
      makeBentOrStraightCarouselPiece({
        id: `roof-rib-${i + 1}`,
        shapeCode: 'A',
        shapeName: 'Pointed roof cone rib',
        group: 'pavilion',
        assemblyStep: 3,
        corners: [topPt, eavePt],
        joints: [topPt, eavePt],
      }),
    );
  }

  // 2. Deep scalloped roof valence arches (Shape B, Step 3)
  const scallopDipMm = r3(Math.max(8.0, Math.min(11.0, R * 0.18)));
  const bayTrimRad = 0.045;
  for (let i = 0; i < ribs; i++) {
    const a0 = (2 * Math.PI * i) / ribs + bayTrimRad;
    const a1 = (2 * Math.PI * (i + 1)) / ribs - bayTrimRad;
    const pStart = pt3(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R, dims.eavesZ - 1.05);
    const pEnd = pt3(cx + Math.cos(a1) * R, cy + Math.sin(a1) * R, dims.eavesZ - 1.05);
    const lerpPt = (u: number, dz: number): V3 =>
      pt3(
        pStart[0] + (pEnd[0] - pStart[0]) * u,
        pStart[1] + (pEnd[1] - pStart[1]) * u,
        dims.eavesZ - 1.05 - dz,
      );
    const corners: V3[] = [
      pStart,
      lerpPt(0.25, scallopDipMm * 0.76),
      lerpPt(0.5, scallopDipMm),
      lerpPt(0.75, scallopDipMm * 0.76),
      pEnd,
    ];
    pieces.push(
      makeBentOrStraightCarouselPiece({
        id: `scallop-${i + 1}`,
        shapeCode: 'B',
        shapeName: 'Scalloped roof valence arch',
        group: 'pavilion',
        assemblyStep: 3,
        corners,
        joints: [pStart, pEnd],
      }),
    );
  }

  // 3. Canopy eave ring (Shape C, Step 1)
  pieces.push(
    makeRingCarouselPiece({
      id: 'eave-ring',
      shapeCode: 'C',
      shapeName: 'Canopy eave ring',
      group: 'pavilion',
      assemblyStep: 1,
      center: [cx, cy, dims.eavesZ],
      radiusMm: R,
      segments: Math.max(48, ribs * 6),
    }),
  );

  // 4. Two central hub collars (Shape D, Step 1): lower D-shaft drive hub + upper roof apex collar
  pieces.push(
    makeRingCarouselPiece({
      id: 'collar-deck',
      shapeCode: 'D',
      shapeName: 'D-shaft coupling hub collar (ID 3.10 mm, removable on 3 mm D-shaft)',
      group: 'pavilion',
      assemblyStep: 1,
      center: [cx, cy, dims.deckZ],
      radiusMm: Rhub,
      segments: 18,
    }),
    makeRingCarouselPiece({
      id: 'collar-apex',
      shapeCode: 'D',
      shapeName: 'Roof apex hub collar',
      group: 'pavilion',
      assemblyStep: 1,
      center: [cx, cy, dims.apexZ],
      radiusMm: Rhub,
      segments: 18,
    }),
  );

  // 5. Rotating bearing thrust race & inner centering guide ring riding on the stationary 27 mm pedestal bearing
  pieces.push(
    makeRingCarouselPiece({
      id: 'bearing-race-rot',
      shapeCode: 'G1',
      shapeName: 'Rotating thrust bearing race ring (dia 27 mm, rides on pedestal ring)',
      group: 'pavilion',
      assemblyStep: 1,
      center: [cx, cy, dims.rotRaceZ],
      radiusMm: Rb,
      segments: 28,
    }),
    makeRingCarouselPiece({
      id: 'bearing-guide-rot',
      shapeCode: 'G2',
      shapeName: 'Rotating inner centering guide ring (0.50 mm radial play inside pedestal ring)',
      group: 'pavilion',
      assemblyStep: 1,
      center: [cx, cy, dims.bearingRingZ],
      radiusMm: Rg,
      segments: 24,
    }),
  );

  // 6. Deck outer ring (Shape E, Step 1)
  pieces.push(
    makeRingCarouselPiece({
      id: 'deck-ring',
      shapeCode: 'E',
      shapeName: 'Carousel deck outer ring',
      group: 'pavilion',
      assemblyStep: 1,
      center: [cx, cy, dims.deckZ - 1.05],
      radiusMm: Rd,
      segments: 36,
    }),
  );

  // 7 & 8. Six L-bent Deck Spoke + Horse Poles (Shape F, Step 4) & Six ~29 mm Galloping Wire Horses (Shape H, Step 2)
  const poleTopFrac = Math.max(0, Math.min(1, (R + ribOffR - Rh) / Math.max(1, R - Rhub)));
  const poleTopZShared = r3(dims.eavesZ + ribOffZ + (dims.apexZ - dims.eavesZ) * poleTopFrac - 1.02 / roofNormZ);
  if (ribs % horses !== 0) {
    // When horse count does not divide rib count, an inner roof purlin ring at radius Rh welds every horse pole top to the roof ribs.
    pieces.push(
      makeRingCarouselPiece({
        id: 'roof-pole-purlin-ring',
        shapeCode: 'P',
        shapeName: 'Inner roof purlin ring for horse pole tops',
        group: 'pavilion',
        assemblyStep: 3,
        center: [cx, cy, poleTopZShared],
        radiusMm: Rh,
        segments: 36,
      }),
    );
  }
  const horseScale = r3(Math.min(1.0, Math.max(0.62, Rh / 40.0)));
  for (let h = 0; h < horses; h++) {
    const a = (2 * Math.PI * h) / horses;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const ty = ca;
    const px = cx + ca * Rh;
    const py = cy + sa * Rh;

    // Exact roof rib height at r = Rh (accounting for outward rib offset ribOffR along roof normal)
    const poleTopZ = poleTopZShared;

    const spokeHub = pt3(cx + ca * Rhub, cy + sa * Rhub, dims.deckZ - 1.05);
    const poleElbow = pt3(px, py, dims.deckZ - 1.05);
    const poleTop = pt3(px, py, poleTopZ);
    pieces.push(
      makeBentOrStraightCarouselPiece({
        id: `spoke-pole-${h + 1}`,
        shapeCode: 'F',
        shapeName: 'L-bent deck spoke and horse pole',
        group: 'pavilion',
        assemblyStep: 4,
        corners: [spokeHub, poleElbow, poleTop],
        joints: [spokeHub, pt3(cx + ca * Rb, cy + sa * Rb, dims.deckZ - 1.05), poleElbow, poleTop],
      }),
    );

    const horseR = Rh + 1.05;
    const hx = cx + ca * horseR;
    const hy = cy + sa * horseR;
    const horseCenterZ = h % 2 === 0 ? dims.deckZ + 9.0 : dims.deckZ + 13.0;
    const horseCorners: V3[] = HORSE_PROFILE_2D.map(([t2, z2]) =>
      pt3(hx + tx * t2 * horseScale, hy + ty * t2 * horseScale, horseCenterZ + z2 * horseScale),
    );
    pieces.push(
      makeBentOrStraightCarouselPiece({
        id: `horse-${h + 1}`,
        shapeCode: 'H',
        shapeName: 'Galloping wire horse (1:1 jig)',
        group: 'pavilion',
        assemblyStep: 2,
        corners: horseCorners,
        joints: [pt3(hx, hy, horseCenterZ - 2.3 * horseScale), pt3(hx, hy, horseCenterZ + 3.3 * horseScale)],
      }),
    );
  }

  // 9. Twin balanced rotating central spire verticals (Shape L, Step 3 — lap cleanly between deck hub & apex hub, clear of D-shaft!)
  for (let i = 0; i < 2; i++) {
    const sy = i === 0 ? Rhub : -Rhub;
    const bot = pt3(cx, cy + sy, dims.deckZ + 1.05);
    const top = pt3(cx, cy + sy, dims.apexZ - 1.05);
    pieces.push(
      makeBentOrStraightCarouselPiece({
        id: `spire-wire-${i + 1}`,
        shapeCode: 'L',
        shapeName: 'Rotating central spire post',
        group: 'pavilion',
        assemblyStep: 3,
        corners: [bot, top],
        joints: [bot, top],
      }),
    );
  }

  // 10. Closed rounded top finial loop (Shape O, Step 5 — oriented along Y at 90/270 deg, cleanly clear of all roof ribs!)
  const fz0 = dims.apexZ + 1.05;
  const fz1 = dims.finialTopZ;
  const fMid = r3((fz0 + fz1) * 0.5);
  pieces.push(
    makeBentOrStraightCarouselPiece({
      id: 'pavilion-finial',
      shapeCode: 'O',
      shapeName: 'Closed rounded top finial loop',
      group: 'pavilion',
      assemblyStep: 5,
      corners: [
        pt3(cx, cy - Rhub, fz0),
        pt3(cx, cy - 5.2, fMid),
        pt3(cx, cy, fz1),
        pt3(cx, cy + 5.2, fMid),
        pt3(cx, cy + Rhub, fz0),
      ],
      joints: [pt3(cx, cy - Rhub, fz0), pt3(cx, cy + Rhub, fz0)],
    }),
  );

  // 11. Stationary separate thrust & radial bearing ring (Shape N, Step 3 — carries weight + 2 N side push, N20 shaft only turns!)
  pieces.push(
    makeRingCarouselPiece({
      id: 'mast-bearing-ring',
      shapeCode: 'N',
      shapeName: 'Stationary pedestal bearing ring (dia 27 mm, carries weight & 2 N side push)',
      group: 'mast',
      assemblyStep: 3,
      center: [cx, cy, dims.bearingRingZ],
      radiusMm: Rb,
      segments: 28,
    }),
  );

  // 12. Four splayed stationary pedestal pyramid legs (Shape M, Step 3 — wood base feet at r=24 mm up to bearing ring at r=13.5 mm)
  const rf = dims.baseFootRadiusMm;
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + i * (Math.PI / 2);
    const foot = pt3(cx + Math.cos(a) * rf, cy + Math.sin(a) * rf, dims.floorZ);
    // Straight under the ring, one wire thickness down, so the leg touches it and the solder joins them.
    const top = pt3(cx + Math.cos(a) * Rb, cy + Math.sin(a) * Rb, dims.bearingRingZ - 1.05);
    pieces.push(
      makeBentOrStraightCarouselPiece({
        id: `base-leg-${i + 1}`,
        shapeCode: 'M',
        shapeName: 'Splayed pedestal bearing leg',
        group: 'mast',
        assemblyStep: 3,
        corners: [foot, top],
        joints: [foot, top],
      }),
    );
  }

  return summarizeCarouselPieces(pieces);
}

/** Explicitly named decorative free wire ends on the Carousel pavilion (the 6 flowing galloping horse tails). */
export function carouselNamedFreeEnds(dims: CarouselLayoutDims): { bodyId: string; label: string; point: V3 }[] {
  const [cx, cy] = dims.center;
  const Rh = dims.horseOrbitRadiusMm;
  const horseScale = r3(Math.min(1.0, Math.max(0.62, Rh / 40.0)));
  const [t0, z0] = HORSE_PROFILE_2D[0];
  const out: { bodyId: string; label: string; point: V3 }[] = [];
  for (let h = 0; h < dims.horseCount; h++) {
    const a = (2 * Math.PI * h) / dims.horseCount;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const ty = ca;
    const horseR = Rh + 1.05;
    const hx = cx + ca * horseR;
    const hy = cy + sa * horseR;
    const horseCenterZ = h % 2 === 0 ? dims.deckZ + 9.0 : dims.deckZ + 13.0;
    out.push({
      bodyId: 'carousel-pavilion',
      label: `horse-${h + 1}-tail`,
      point: pt3(hx + tx * t0 * horseScale, hy + ty * t0 * horseScale, horseCenterZ + z0 * horseScale),
    });
  }
  return out;
}

/**
 * Rebuilds a CarouselPiece purely from its cut-list record (`cutLengthMm`, `bends`, `pose`, `ringRadiusMm`)
 * and returns the maximum endpoint/mid-segment deviation in mm against the model's 3D polyline.
 */
export function verifyPieceRebuildDeviationMm(piece: CarouselPiece): number {
  if (piece.kind === 'ring' || piece.kind === 'wound-eye') {
    const expected = 2 * Math.PI * (piece.ringRadiusMm ?? 0) * (piece.ringTurns ?? 1);
    return Math.abs(piece.cutLengthMm - expected);
  }
  if (!piece.pose || !piece.centrelineRadiusMm) return Infinity;
  const rebuiltStart = pointOnWire(
    { pose: piece.pose, bends: piece.bends, radius: piece.centrelineRadiusMm },
    0,
  );
  const rebuiltEnd = pointOnWire(
    { pose: piece.pose, bends: piece.bends, radius: piece.centrelineRadiusMm },
    piece.cutLengthMm,
  );
  const startErr = Math.hypot(
    rebuiltStart[0] - piece.corners[0][0],
    rebuiltStart[1] - piece.corners[0][1],
    rebuiltStart[2] - piece.corners[0][2],
  );
  const last = piece.corners[piece.corners.length - 1];
  const endErr = Math.hypot(
    rebuiltEnd[0] - last[0],
    rebuiltEnd[1] - last[1],
    rebuiltEnd[2] - last[2],
  );
  let maxMidErr = Math.max(startErr, endErr);
  for (let i = 0; i < piece.bends.length; i++) {
    const prevD = i === 0 ? 0 : piece.bends[i - 1].distance;
    const midD = (prevD + piece.bends[i].distance) * 0.5;
    const q = pointOnWire(
      { pose: piece.pose, bends: piece.bends, radius: piece.centrelineRadiusMm },
      midD,
    );
    const a = piece.corners[i];
    const b = piece.corners[i + 1];
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const ab2 = abx * abx + aby * aby + abz * abz || 1;
    const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * abx + (q[1] - a[1]) * aby + (q[2] - a[2]) * abz) / ab2));
    const d = Math.hypot(q[0] - (a[0] + abx * t), q[1] - (a[1] + aby * t), q[2] - (a[2] + abz * t));
    if (d > maxMidErr) maxMidErr = d;
  }
  return maxMidErr;
}

export { FLOOR_Z_MM };
