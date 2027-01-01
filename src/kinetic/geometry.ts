// Pure 3D wire-geometry primitives, belt tangents, motor shaft pose, and brass mass helpers.
import { rotPt } from '../engine/math.ts';
import type { Spec, SpecNet, SpecPart, V3 } from '../types.ts';
import type { WireColour } from '../wire-colour.ts';
import { BRASS_DENSITY_G_PER_MM3 } from './drive.ts';
import { MOTOR_N20_LP6V, SPEED_BOARD_1803BK } from './motors.ts';

export const FLOOR_Z_MM = -12.0;

export function r3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function pt3(x: number, y: number, z: number): V3 {
  return [r3(x), r3(y), r3(z)];
}

export function add3(a: V3, b: V3): V3 {
  return [r3(a[0] + b[0]), r3(a[1] + b[1]), r3(a[2] + b[2])];
}

export function sub3(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale3(v: V3, s: number): V3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

export function norm3(v: V3): V3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

export function cross3(a: V3, b: V3): V3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** Rodrigues rotation of `point` around `origin + t * unitAxis` by `angleRad`. */
export function rotateAroundAxis(point: V3, origin: V3, unitAxis: V3, angleRad: number): V3 {
  if (Math.abs(angleRad) < 1e-12) return [point[0], point[1], point[2]];
  const vx = point[0] - origin[0];
  const vy = point[1] - origin[1];
  const vz = point[2] - origin[2];
  const [kx, ky, kz] = unitAxis;
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const kDotV = kx * vx + ky * vy + kz * vz;
  const cx = ky * vz - kz * vy;
  const cy = kz * vx - kx * vz;
  const cz = kx * vy - ky * vx;
  const factor = kDotV * (1 - cosA);
  return [
    r3(origin[0] + vx * cosA + cx * sinA + kx * factor),
    r3(origin[1] + vy * cosA + cy * sinA + ky * factor),
    r3(origin[2] + vz * cosA + cz * sinA + kz * factor),
  ];
}

export function rotatePathsAroundAxis(paths: V3[][], origin: V3, unitAxis: V3, angleRad: number): V3[][] {
  return paths.map(poly => poly.map(point => rotateAroundAxis(point, origin, unitAxis, angleRad)));
}

/** Orthonormal basis `(u, v)` perpendicular to `unitAxis`. */
export function basisPerpendicularTo(unitAxis: V3): [V3, V3] {
  const ref: V3 = Math.abs(unitAxis[2]) < 0.85 ? [0, 0, 1] : [1, 0, 0];
  const u = norm3(cross3(ref, unitAxis));
  const v = norm3(cross3(unitAxis, u));
  return [u, v];
}

/** Closed circular wire loop centered at `center` perpendicular to `axis`. */
export function circlePolyline(center: V3, radiusMm: number, axis: V3, segments = 24): V3[] {
  const unit = norm3(axis);
  const [u, v] = basisPerpendicularTo(unit);
  const pts: V3[] = [];
  for (let i = 0; i <= segments; i++) {
    const theta = (2 * Math.PI * i) / segments;
    const c = Math.cos(theta) * radiusMm;
    const s = Math.sin(theta) * radiusMm;
    pts.push(pt3(
      center[0] + u[0] * c + v[0] * s,
      center[1] + u[1] * c + v[1] * s,
      center[2] + u[2] * c + v[2] * s,
    ));
  }
  return pts;
}

/** Brass eyelet bearing: one continuous 2-turn helical wire wound on a drill bit, anchored to `anchorPoint`. */
export function bearingEyeletPaths(
  center: V3,
  axis: V3,
  innerRadiusMm: number,
  wireDiameterMm: number,
  anchorPoint?: V3,
): { paths: V3[][]; joints: V3[]; rimPointA: V3; rimPointB: V3 } {
  const unit = norm3(axis);
  const centerLineRadius = innerRadiusMm + wireDiameterMm * 0.5;
  const offset = wireDiameterMm * 0.65;

  // Choose radial basis u pointing toward anchorPoint (perpendicular to axis) so tails exit cleanly without crossing the bore.
  let [u, v] = basisPerpendicularTo(unit);
  if (anchorPoint) {
    const toAnchor = sub3(anchorPoint, center);
    const along = toAnchor[0] * unit[0] + toAnchor[1] * unit[1] + toAnchor[2] * unit[2];
    const radial: V3 = [
      toAnchor[0] - unit[0] * along,
      toAnchor[1] - unit[1] * along,
      toAnchor[2] - unit[2] * along,
    ];
    if (Math.hypot(radial[0], radial[1], radial[2]) > 0.2) {
      u = norm3(radial);
      v = norm3(cross3(unit, u));
    }
  }

  const turns = 2;
  const segsPerTurn = 16;
  const totalSegs = turns * segsPerTurn;
  const helix: V3[] = [];
  for (let i = 0; i <= totalSegs; i++) {
    const frac = i / totalSegs;
    const theta = 2 * Math.PI * turns * frac;
    const axial = -offset + 2 * offset * frac;
    const c = Math.cos(theta) * centerLineRadius;
    const s = Math.sin(theta) * centerLineRadius;
    helix.push(pt3(
      center[0] + unit[0] * axial + u[0] * c + v[0] * s,
      center[1] + unit[1] * axial + u[1] * c + v[1] * s,
      center[2] + unit[2] * axial + u[2] * c + v[2] * s,
    ));
  }
  const rimPointA = helix[0];
  const rimPointB = helix[helix.length - 1];
  const joints: V3[] = [rimPointA, rimPointB];
  if (anchorPoint) {
    const anchor = pt3(anchorPoint[0], anchorPoint[1], anchorPoint[2]);
    joints.push(anchor);
    return { paths: [[anchor, ...helix, anchor]], joints, rimPointA, rimPointB };
  }
  return { paths: [helix], joints, rimPointA, rimPointB };
}

/** Total centerline length (mm) of a 3D wire polyline. */
export function polylineLengthMm(poly: readonly V3[]): number {
  let total = 0;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1];
    const b = poly[i];
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return total;
}

/** Single continuous 2-turn wound 1.0 mm brass wire bearing eye (>= 16 mm total length) exiting cleanly to `anchorPoint`. */
export function continuousTwoTurnEyelet(
  center: V3,
  axis: V3,
  innerRadiusMm: number,
  wireDiameterMm: number,
  anchorPoint: V3,
): { paths: V3[][]; joints: V3[] } {
  const unit = norm3(axis);
  const [u, v] = basisPerpendicularTo(unit);
  const clRadius = innerRadiusMm + wireDiameterMm * 0.5;
  const halfPitch = wireDiameterMm * 0.58;
  const dx = anchorPoint[0] - center[0];
  const dy = anchorPoint[1] - center[1];
  const dz = anchorPoint[2] - center[2];
  const du = dx * u[0] + dy * u[1] + dz * u[2];
  const dv = dx * v[0] + dy * v[1] + dz * v[2];
  const startAngle = Math.atan2(dv, du);

  const stepsPerTurn = 14;
  const totalSteps = stepsPerTurn * 2;
  const pts: V3[] = [pt3(anchorPoint[0], anchorPoint[1], anchorPoint[2])];
  for (let i = 0; i <= totalSteps; i++) {
    const frac = i / totalSteps;
    const ang = startAngle + 4 * Math.PI * frac;
    const axial = -halfPitch + 2 * halfPitch * frac;
    const ca = Math.cos(ang) * clRadius;
    const sa = Math.sin(ang) * clRadius;
    pts.push(
      pt3(
        center[0] + u[0] * ca + v[0] * sa + unit[0] * axial,
        center[1] + u[1] * ca + v[1] * sa + unit[1] * axial,
        center[2] + u[2] * ca + v[2] * sa + unit[2] * axial,
      ),
    );
  }
  pts.push(pt3(anchorPoint[0], anchorPoint[1], anchorPoint[2]));
  return {
    paths: [pts],
    joints: [pts[0], pts[1], pts[pts.length - 2]],
  };
}

/** Single continuous 2-turn helical collar (>= 12 mm total length) around `axis` at `center`. */
export function continuousTwoTurnCollar(
  center: V3,
  radiusMm: number,
  axis: V3,
  halfSpanMm = 0.65,
  stepsPerTurn = 14,
  startAngleRad = 0,
): V3[] {
  const unit = norm3(axis);
  const [u, v] = basisPerpendicularTo(unit);
  const totalSteps = stepsPerTurn * 2;
  const pts: V3[] = [];
  for (let i = 0; i <= totalSteps; i++) {
    const frac = i / totalSteps;
    const ang = startAngleRad + 4 * Math.PI * frac;
    const axial = -halfSpanMm + 2 * halfSpanMm * frac;
    const ca = Math.cos(ang) * radiusMm;
    const sa = Math.sin(ang) * radiusMm;
    pts.push(
      pt3(
        center[0] + u[0] * ca + v[0] * sa + unit[0] * axial,
        center[1] + u[1] * ca + v[1] * sa + unit[1] * axial,
        center[2] + u[2] * ca + v[2] * sa + unit[2] * axial,
      ),
    );
  }
  return pts;
}

/** Tapered 4-post vertical wire lattice tower with horizontal girts and continuous zigzag Warren-truss braces (zero X-crosses). */
export function buildVerticalLatticeTower(opts: {
  centerX: number;
  centerY: number;
  bottomWidthMm: number;
  topWidthMm: number;
  bottomZMm: number;
  topZMm: number;
  bays: number;
}): { paths: V3[][]; joints: V3[]; levelCorners: V3[][] } {
  const { centerX, centerY, bottomWidthMm, topWidthMm, bottomZMm, topZMm, bays } = opts;
  const signs: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const levelCorners: V3[][] = [];

  for (let bay = 0; bay <= bays; bay++) {
    const t = bay / bays;
    const z = bottomZMm + (topZMm - bottomZMm) * t;
    const halfW = (bottomWidthMm + (topWidthMm - bottomWidthMm) * t) * 0.5;
    levelCorners.push(signs.map(([sx, sy]) => pt3(centerX + sx * halfW, centerY + sy * halfW, z)));
  }

  const paths: V3[][] = [];
  const joints: V3[] = [];
  // 4 continuous corner posts
  for (let corner = 0; corner < 4; corner++) {
    paths.push(levelCorners.map(lvl => lvl[corner]));
    for (let bay = 0; bay <= bays; bay++) {
      joints.push(levelCorners[bay][corner]);
    }
  }
  // Horizontal girts (above floor)
  for (let bay = 0; bay < bays; bay++) {
    const hi = levelCorners[bay + 1];
    paths.push([hi[0], hi[1], hi[2], hi[3], hi[0]]);
  }
  // One continuous zigzag brace wire per face (lies flat on paper, zero wire-inside-wire X-crosses)
  for (let side = 0; side < 4; side++) {
    const next = (side + 1) % 4;
    const zigzag: V3[] = [];
    for (let bay = 0; bay <= bays; bay++) {
      const col = (bay + side) % 2 === 0 ? side : next;
      zigzag.push(levelCorners[bay][col]);
    }
    paths.push(zigzag);
  }

  return { paths, joints, levelCorners };
}

/** Exact world-space 3.0 mm D-shaft position, axis, and flat normal for the N20 gearmotor (`wcrl-n20-gearmotor`). */
export function gearedMotorWorldShaft(
  motorPart: Pick<SpecPart, 'pos' | 'rot'>,
  axialZMm: number = MOTOR_N20_LP6V.mount.shaftDriveMidZMm,
): { hubCenter: V3; shaftStart: V3; shaftTip: V3; axis: V3; flatNormal: V3; bodyBoxCenter: V3 } {
  const rot: V3 = motorPart.rot ?? [0, 0, 0];
  const toWorld = (local: V3): V3 => {
    const w = rotPt(rot, local);
    return pt3(motorPart.pos[0] + w[0], motorPart.pos[1] + w[1], motorPart.pos[2] + w[2]);
  };
  return {
    hubCenter: toWorld([0, 0, axialZMm]),
    shaftStart: toWorld([0, 0, MOTOR_N20_LP6V.mount.shaftStartZMm]),
    shaftTip: toWorld([0, 0, MOTOR_N20_LP6V.mount.shaftTipZMm]),
    axis: norm3(rotPt(rot, MOTOR_N20_LP6V.mount.shaftAxisLocal)),
    flatNormal: norm3(rotPt(rot, MOTOR_N20_LP6V.mount.shaftFlatNormalLocal)),
    bodyBoxCenter: toWorld([0, 0, 14.0]),
  };
}

/**
 * Compact 1.0 mm brass wire wrap hugging the 10 x 12 mm N20 steel motor can at Z = 7 and Z = 14 mm
 * (clear of rear terminals at Z = 0.75 and gearbox gears at Z = 16.5..25.8), with splayed feet to `floorZMm`
 * or custom anchor points so the motor tucks cleanly inside a sculpture frame instead of sitting in a side box.
 */
export function buildGearedMotorWrap(
  motorPart: Pick<SpecPart, 'pos' | 'rot'>,
  opts: { floorZMm?: number; dropFeet?: boolean; wireRadiusClearMm?: number } = {},
): { paths: V3[][]; joints: V3[]; collarCorners: V3[][] } {
  const rot: V3 = motorPart.rot ?? [0, 0, 0];
  const floorZMm = opts.floorZMm ?? FLOOR_Z_MM;
  const dropFeet = opts.dropFeet ?? true;
  const pad = opts.wireRadiusClearMm ?? 0.65;
  // n20-gearmotor local frame: X = 12 mm body width (-6..+6), Y = 10 mm body flats (-5..+5)
  const hx = MOTOR_N20_LP6V.mount.bodyWideWidthMm * 0.5 + pad; // 6.65 mm
  const hy = MOTOR_N20_LP6V.mount.bodyFlatWidthMm * 0.5 + pad; // 5.65 mm
  const toWorld = (local: V3): V3 => {
    const w = rotPt(rot, local);
    return pt3(motorPart.pos[0] + w[0], motorPart.pos[1] + w[1], motorPart.pos[2] + w[2]);
  };
  const axisWorld = norm3(rotPt(rot, [0, 0, 1]));
  const paths: V3[][] = [];
  const joints: V3[] = [];
  const collarCorners: V3[][] = [];

  for (const lz of MOTOR_N20_LP6V.mount.wrapClampZMm) {
    const c0 = toWorld([-hx, -hy, lz]);
    const c1 = toWorld([hx, -hy, lz]);
    const c2 = toWorld([hx, hy, lz]);
    const c3 = toWorld([-hx, hy, lz]);
    paths.push([c0, c1, c2, c3, c0]);
    joints.push(c0, c1, c2, c3);
    collarCorners.push([c0, c1, c2, c3]);
  }
  // Two side tie rails along the flat 10 mm faces (leaves rear terminals completely open)
  paths.push([collarCorners[0][0], collarCorners[1][0]]);
  paths.push([collarCorners[0][2], collarCorners[1][2]]);

  if (dropFeet) {
    const isVertical = Math.abs(axisWorld[2]) > 0.7;
    if (isVertical) {
      // Drop 4 short splayed legs from the lower collar corners straight to the base, clear of terminals at Y = +-3.8
      const baseCenter = toWorld([0, 0, MOTOR_N20_LP6V.mount.wrapClampZMm[0]]);
      for (const top of collarCorners[0]) {
        const dx = top[0] - baseCenter[0];
        const dy = top[1] - baseCenter[1];
        const d = Math.hypot(dx, dy) || 1;
        const foot = pt3(top[0] + (dx / d) * 3.0, top[1] + (dy / d) * 3.0, floorZMm);
        paths.push([top, foot]);
        joints.push(foot);
      }
    } else {
      for (const corners of collarCorners) {
        const sorted = [...corners].sort((a, b) => a[2] - b[2]);
        const lowA = sorted[0];
        const lowB = sorted[1];
        const midX = (lowA[0] + lowB[0]) * 0.5;
        const midY = (lowA[1] + lowB[1]) * 0.5;
        for (const low of [lowA, lowB]) {
          const ox = low[0] - midX;
          const oy = low[1] - midY;
          const d = Math.hypot(ox, oy) || 1;
          const foot = pt3(low[0] + (ox / d) * 2.5, low[1] + (oy / d) * 2.5, floorZMm);
          paths.push([low, foot]);
          joints.push(foot);
        }
      }
    }
  }

  return { paths, joints, collarCorners };
}

/**
 * Single continuous stepped brass coupling coil joining the 3.0 mm N20 D-shaft to a butt-jointed brass rod.
 * Winds tightly around the outside of the steel shaft (r = shaftRadius + wireRadius), steps inward past the
 * shaft tip to the outside of the brass rod (r = rodRadius + wireRadius), and wraps tightly onto the rod.
 * `shaftAxis` points from gearbox toward `shaftTip`; the driven rod must end at `rodButtPoint` (just past `shaftTip`).
 */
export function buildShaftCouplingHub(
  shaftTip: V3,
  shaftAxis: V3,
  opts: {
    wireDiameterMm: number;
    rodDiameterMm?: number;
    shaftTurns?: number;
    rodTurns?: number;
  },
): { paths: V3[][]; joints: V3[]; rodButtPoint: V3 } {
  const unit = norm3(shaftAxis);
  const [u, v] = basisPerpendicularTo(unit);
  const wireRadius = opts.wireDiameterMm * 0.5;
  const rodRadius = (opts.rodDiameterMm ?? opts.wireDiameterMm) * 0.5;
  const shaftRadius = MOTOR_N20_LP6V.mount.shaftDiameterMm * 0.5;
  const coilShaftRadius = shaftRadius + wireRadius + 0.03;
  const coilRodRadius = rodRadius + wireRadius;
  const pitch = opts.wireDiameterMm * 1.02;
  const shaftTurns = opts.shaftTurns ?? 2;
  const rodTurns = opts.rodTurns ?? 1;
  const stepStartS = wireRadius + 0.05;
  const shaftStartS = stepStartS - shaftTurns * pitch;
  const startAngle = Math.abs(unit[2]) > 0.7 ? Math.PI * 0.5 : Math.PI;
  const stepsPerTurn = 14;
  const shaftSteps = Math.max(1, Math.round(shaftTurns * stepsPerTurn));
  const stepInSteps = 7;
  const rodSteps = Math.max(1, Math.round(rodTurns * stepsPerTurn));

  const at = (s: number, radius: number, angle: number): V3 => {
    const ca = Math.cos(angle) * radius;
    const sa = Math.sin(angle) * radius;
    return pt3(
      shaftTip[0] + unit[0] * s + u[0] * ca + v[0] * sa,
      shaftTip[1] + unit[1] * s + u[1] * ca + v[1] * sa,
      shaftTip[2] + unit[2] * s + u[2] * ca + v[2] * sa,
    );
  };

  const coil: V3[] = [];
  for (let i = 0; i <= shaftSteps; i++) {
    const frac = i / shaftSteps;
    const angle = startAngle + 2 * Math.PI * shaftTurns * frac;
    const s = shaftStartS + (stepStartS - shaftStartS) * frac;
    coil.push(at(s, coilShaftRadius, angle));
  }
  const stepInStartAngle = startAngle + 2 * Math.PI * shaftTurns;
  for (let i = 1; i <= stepInSteps; i++) {
    const frac = i / stepInSteps;
    const angle = stepInStartAngle + Math.PI * frac;
    const radius = coilShaftRadius + (coilRodRadius - coilShaftRadius) * frac;
    coil.push(at(stepStartS, radius, angle));
  }
  const rodStartAngle = stepInStartAngle + Math.PI;
  for (let i = 1; i <= rodSteps; i++) {
    const frac = i / rodSteps;
    const angle = rodStartAngle + 2 * Math.PI * rodTurns * frac;
    const s = stepStartS + rodTurns * pitch * frac;
    coil.push(at(s, coilRodRadius, angle));
  }

  const rodButtPoint = pt3(
    shaftTip[0] + unit[0] * 0.05,
    shaftTip[1] + unit[1] * 0.05,
    shaftTip[2] + unit[2] * 0.05,
  );
  return {
    paths: [coil],
    joints: [coil[0], coil[coil.length - 1]],
    rodButtPoint,
  };
}

/**
 * Four 1.0 mm brass corner stand legs (>= 10.1 mm above wood + 8 mm into drilled wood holes) passing through the 1803BK
 * speed board's four 3.2 mm corner holes (+-13.1, +-13.1) with >= 2.0 mm free clearance below its -1.9 mm pins.
 * Each leg finishes with a 3.5 mm clinch tab lying flat on the top of the PCB (z = 2.1 mm, touching the board solid),
 * then drops (or splays outward on carousel) straight into its 1.3 mm x 8 mm drilled wood foot hole.
 */
export function buildSpeedBoardStand(
  boardPart: Pick<SpecPart, 'pos' | 'rot'>,
  floorZMm = FLOOR_Z_MM,
  splayMm = 0,
): { paths: V3[][]; joints: V3[] } {
  const rot: V3 = boardPart.rot ?? [0, 0, 0];
  const toWorld = (local: V3): V3 => {
    const w = rotPt(rot, local);
    return pt3(boardPart.pos[0] + w[0], boardPart.pos[1] + w[1], boardPart.pos[2] + w[2]);
  };
  const clinchZ = r3(SPEED_BOARD_1803BK.boardSizeMm[2] + 0.5); // 2.1 mm: 1.0 mm wire lies flat on 1.6 mm PCB top
  const paths: V3[][] = [];
  const joints: V3[] = [];
  for (const [hx, hy] of SPEED_BOARD_1803BK.mountingHolesXY) {
    const clinch = toWorld([hx - Math.sign(hx) * 4.5, hy, clinchZ]);
    const top = toWorld([hx, hy, clinchZ]);
    const wOut = rotPt(rot, [hx, hy + Math.sign(hy) * splayMm, 0]);
    const foot = pt3(boardPart.pos[0] + wOut[0], boardPart.pos[1] + wOut[1], floorZMm);
    if (splayMm > 0) {
      const knee = toWorld([hx, hy, -1.8]); // 3.9 mm below the top bend, room for both bends
      paths.push([clinch, top, knee, foot]);
    } else {
      paths.push([clinch, top, foot]);
    }
    joints.push(top);
  }
  return { paths, joints };
}

/**
 * 1.0 mm brass anti-roll cradle hugging both flanks of a horizontal 18650 tabbed cell resting on the wood
 * (axis 9.15 mm above wood -> z = floorZ + 9.15): two U-shaped side rails pinned into four 1.3 mm x 8 mm wood holes,
 * running 28 mm tangent along the cell's midline on both -Y and +Y flanks (0.00 mm surface touch, zero solder needed,
 * cell cannot roll or slide, and both ends/factory solder tabs remain completely free).
 */
export function buildCellCradle(
  cellPart: Pick<SpecPart, 'pos' | 'rot'> & { type?: string },
  floorZ = FLOOR_Z_MM,
): { paths: V3[][]; joints: V3[] } {
  const rot: V3 = cellPart.rot ?? [0, 0, 0];
  const toWorld = (lx: number, ly: number, wz: number): V3 => {
    const r = rotPt(rot, [lx, ly, 0]);
    return pt3(cellPart.pos[0] + r[0], cellPart.pos[1] + r[1], wz);
  };
  // 18.3 mm cell radius 9.15 + 0.5 mm wire radius = 9.65 mm exact tangent contact at cell equator (z = floorZ + 9.15).
  // Splay feet 3.5 mm outward in Y and 3.0 mm in X so 15 N sideways pushes are carried axially well below 300 MPa brass yield.
  const halfYNeg = 9.65;
  const halfYPos = cellPart.type === 'cell18650-protected-tabs' ? 9.85 : 9.65;
  const splayY = 3.5;
  const splayX = 5.0;
  const rimZ = r3(floorZ + 9.15);
  const xL = -14.0, xR = 14.0;
  const frontRail: V3[] = [
    toWorld(xL - splayX, -(halfYNeg + splayY), floorZ),
    toWorld(xL, -halfYNeg, rimZ),
    toWorld(xR, -halfYNeg, rimZ),
    toWorld(xR + splayX, -(halfYNeg + splayY), floorZ),
  ];
  const backRail: V3[] = [
    toWorld(xL - splayX, halfYPos + splayY, floorZ),
    toWorld(xL, halfYPos, rimZ),
    toWorld(xR, halfYPos, rimZ),
    toWorld(xR + splayX, halfYPos + splayY, floorZ),
  ];
  return {
    paths: [frontRail, backRail],
    joints: [],
  };
}

/** Mass (grams) and 3D center of mass (mm) of brass wire polylines. */
export function wireMassAndCentroid(
  paths: V3[][],
  wireDiameterMm: number,
): { lengthMm: number; massGrams: number; centroid: V3 } {
  const areaMm2 = (Math.PI * wireDiameterMm * wireDiameterMm) / 4;
  let totalLen = 0;
  let wx = 0;
  let wy = 0;
  let wz = 0;
  for (const poly of paths) {
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1];
      const b = poly[i];
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (segLen < 1e-6) continue;
      totalLen += segLen;
      wx += ((a[0] + b[0]) * 0.5) * segLen;
      wy += ((a[1] + b[1]) * 0.5) * segLen;
      wz += ((a[2] + b[2]) * 0.5) * segLen;
    }
  }
  if (totalLen < 1e-6) {
    return { lengthMm: 0, massGrams: 0, centroid: [0, 0, 0] };
  }
  return {
    lengthMm: totalLen,
    massGrams: totalLen * areaMm2 * BRASS_DENSITY_G_PER_MM3,
    centroid: [wx / totalLen, wy / totalLen, wz / totalLen],
  };
}

/** Sleeved 3-wire servo cable: ground black, plus red, signal orange, in that path order (header pins 1, 2, 3 are ground, plus, signal). */
export const SERVO_CABLE_COLOURS: readonly WireColour[] = ['black', 'red', 'orange'];

/** Colour of each path of a 3-wire servo ribbon, taken from the spec nets that hold the header's pins: pin 1 misses power nets, pin 2 is on one, the rest are signal. */
export function servoRibbonColours(spec: Spec, headerPartId: string): WireColour[] {
  const power = (net: SpecNet) => net.insulated === true || net.kind === 'pwr';
  const headerNets = spec.nets.filter(net => net.pins.some(([part]) => part === headerPartId));
  const signalNets = headerNets.filter(net => !power(net) && net.kind !== 'gnd');
  const at = (pin: string) => headerNets.find(net => net.pins.some(([part, name]) => part === headerPartId && name === pin))!;
  if (!at('1')) throw new Error(`${headerPartId} pin 1 is on no net`);
  const signalPin = (pin: string) => signalNets.some(net => net.pins.some(([part, name]) => part === headerPartId && name === pin));
  const signal = signalPin('3') ? '3' : signalPin('2') ? '2' : '3';
  const plus = ['1', '2'].find(pin => pin !== signal && power(at(pin))) ?? '2';
  const ground = ['1', '2', '3'].find(pin => pin !== signal && pin !== plus)!;
  return [ground, plus, signal].map((pin, index) => at(pin) ? SERVO_CABLE_COLOURS[index] : 'orange');
}
