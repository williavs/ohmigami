// Public facade for moving wire sculptures (pure TypeScript, no DOM or Three.js).
import type { FrameSegment } from '../engine/frame.ts';
import type { Mat3 } from '../engine/math.ts';
import type { PartObb } from '../engine/obb.ts';
import type { Spec } from '../types.ts';
import { evaluateClosedCircuit, type ClosedCircuitState } from './circuit-closed.ts';
import { walkMovingLightCurrentPaths, type MovingLightPathTrace } from './current-path.ts';
import { checkKineticBuildability, evaluateKineticPoseAt, findFerrisRimShortAtPose } from './checks.ts';
import {
  centrifugalSwingRad,
  computeGearedDriveSpecification,
  GEARED_LIMIT_RESISTOR_2W,
  GRAVITY_M_PER_S2,
} from './drive.ts';
import { KINETIC_MOTORS, MOTOR_130_711, MOTOR_N20_LP6V, N20_LP_6V_RATIOS, SERVO_1143, SPEED_BOARD_1803BK } from './motors.ts';
import {
  DEFAULT_FERRIS_FILAMENT_MM,
  ferrisFilamentOptionsFor,
  filamentResistorFor,
  filamentSpecFor,
  LED_FILAMENTS,
  ledResistorFor,
  type LedFilamentLengthMm,
  type LedFilamentSpec,
  type OfferedFilamentLengthMm,
} from './light-sticks.ts';
import { buildCarouselKinetic, makeCarouselSpec } from './carousel.ts';
import {
  buildFerrisWheelKinetic,
  ferrisRimHalfWidthMm,
  SEAT_LED_STANDIN_NAME,
  SEAT_LED_STANDIN_TYPE,
  SEAT_RESISTOR_OHMS,
  SEAT_RESISTOR_PART_TYPE,
} from './ferris-wheel.ts';
import { buildFlappingBirdKinetic, makeFlappingBirdSpec } from './flapping-bird.ts';
import { buildHelicopterKinetic } from './helicopter.ts';
import { buildOilRigKinetic } from './oil-rig.ts';
import {
  buildRadarKinetic,
  makeRadarSpec,
  RADAR_SWEEP_SECTOR_DEG,
  type RadarBuildOptions,
} from './radar.ts';
import {
  buildRocketPadKinetic,
  makeRocketPadSpec,
  ROCKET_DOES_NOT_FLY_NOTE,
  type RocketPadBuildOptions,
} from './rocket-pad.ts';
import {
  buildServoGateKinetic,
  CONTACT_TOUCH_GAP_TOL_MM,
  makeServoGateSpec,
  measureServoGateContactGapMm,
  SERVO_1143_DATASHEET,
  type ServoGateBuildOptions,
} from './servo-gate.ts';
import {
  makeFerrisWheelSpec,
  makeHelicopterSpec,
  makeOilRigSpec,
  type FerrisWheelBuildOptions,
  type HelicopterBuildOptions,
  type OilRigBuildOptions,
} from './spec-builders.ts';
import {
  checkKineticGuideModel,
  kineticGuideModelOf,
  kineticPieceRebuildErrorMm,
  registerKineticGuideHook,
  standardDrillBitMm,
  type KineticBearingGuide,
  type KineticGuideFault,
  type KineticGuideHook,
  type KineticGuideModel,
  type KineticPiece,
  type KineticPieceKind,
  type KineticUnitDef,
  type KineticUnitStage,
  type MotionArrow,
} from './guide-model.ts';
import type { BuiltKinetic, KineticSpec } from './types.ts';

export * from './types.ts';
export {
  centrifugalSwingRad,
  checkKineticBuildability,
  checkKineticGuideModel,
  computeGearedDriveSpecification,
  DEFAULT_FERRIS_FILAMENT_MM,
  evaluateClosedCircuit,
  evaluateKineticPoseAt,
  ferrisFilamentOptionsFor,
  ferrisRimHalfWidthMm,
  filamentResistorFor,
  filamentSpecFor,
  findFerrisRimShortAtPose,
  GEARED_LIMIT_RESISTOR_2W,
  KINETIC_MOTORS,
  LED_FILAMENTS,
  ledResistorFor,
  kineticGuideModelOf,
  kineticPieceRebuildErrorMm,
  makeCarouselSpec,
  makeFerrisWheelSpec,
  makeFlappingBirdSpec,
  makeHelicopterSpec,
  makeOilRigSpec,
  makeRadarSpec,
  makeRocketPadSpec,
  makeServoGateSpec,
  measureServoGateContactGapMm,
  MOTOR_130_711,
  MOTOR_N20_LP6V,
  N20_LP_6V_RATIOS,
  RADAR_SWEEP_SECTOR_DEG,
  registerKineticGuideHook,
  ROCKET_DOES_NOT_FLY_NOTE,
  SEAT_LED_STANDIN_NAME,
  SEAT_LED_STANDIN_TYPE,
  SEAT_RESISTOR_OHMS,
  SEAT_RESISTOR_PART_TYPE,
  SERVO_1143,
  SPEED_BOARD_1803BK,
  standardDrillBitMm,
  walkMovingLightCurrentPaths,
  CONTACT_TOUCH_GAP_TOL_MM,
  SERVO_1143_DATASHEET,
  type ClosedCircuitState,
  type MovingLightPathTrace,
  type KineticBearingGuide,
  type KineticGuideFault,
  type KineticGuideHook,
  type KineticGuideModel,
  type KineticPiece,
  type KineticPieceKind,
  type KineticUnitDef,
  type KineticUnitStage,
  type MotionArrow,
  type ServoGateBuildOptions,
  type FerrisWheelBuildOptions,
  type HelicopterBuildOptions,
  type LedFilamentLengthMm,
  type LedFilamentSpec,
  type OfferedFilamentLengthMm,
  type OilRigBuildOptions,
  type RadarBuildOptions,
  type RocketPadBuildOptions,
};

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function isKineticSpec(value: unknown): value is KineticSpec {
  if (!value || typeof value !== 'object') return false;
  const kind = (value as { kind?: unknown }).kind;
  return (
    kind === 'ferris-wheel' ||
    kind === 'oil-rig' ||
    kind === 'helicopter' ||
    kind === 'servo-gate' ||
    kind === 'carousel' ||
    kind === 'flapping-bird' ||
    kind === 'radar' ||
    kind === 'rocket-pad'
  );
}

/** Extra public/lib mesh IDs needed to render mounted moving LEDs and parts on a kinetic sculpture. */
export function kineticExtraPartTypes(value: unknown): string[] {
  if (!isKineticSpec(value)) return [];
  if (value.kind === 'ferris-wheel') {
    return [
      'led',
      value.seatLedPartType ?? SEAT_LED_STANDIN_TYPE,
      value.seatResistorPartType ?? SEAT_RESISTOR_PART_TYPE,
    ];
  }
  if (value.kind === 'helicopter' && value.rotorPlusNetName) {
    return ['led', value.bladeLedPartType ?? 'led-filament-38mm', 'kc-r-axial-din0207-l6-3m'];
  }
  return ['led'];
}

export function inferKineticSupplyVoltageV(spec: Spec): number {
  const has18650 = spec.parts.some(
    p =>
      p.type === 'kc-batteryholder-18650' ||
      p.type === 'holder-18650-open' ||
      p.type === 'cell18650' ||
      p.type.startsWith('cell18650-'),
  );
  const hasBoost5V = spec.parts.some(p => p.type === 'af-2465-powerboost-1000c' || p.type === 'charger');
  if (has18650 && !hasBoost5V) return 3.7;
  return 5.0;
}

export function buildKinetic(spec: Spec, supplyVoltageV?: number): BuiltKinetic | undefined {
  if (!isKineticSpec(spec.kinetic)) return undefined;
  const k = spec.kinetic;
  const v = supplyVoltageV ?? inferKineticSupplyVoltageV(spec);
  if (k.kind === 'ferris-wheel') return buildFerrisWheelKinetic(spec, k, v);
  if (k.kind === 'oil-rig') return buildOilRigKinetic(spec, k, v);
  if (k.kind === 'servo-gate') return buildServoGateKinetic(spec, k, v);
  if (k.kind === 'carousel') return buildCarouselKinetic(spec, k, v);
  if (k.kind === 'flapping-bird') return buildFlappingBirdKinetic(spec, k, v);
  if (k.kind === 'radar') return buildRadarKinetic(spec, k, v);
  if (k.kind === 'rocket-pad') return buildRocketPadKinetic(spec, k, v);
  return buildHelicopterKinetic(spec, k, v);
}

/** Extracts stationary kinetic frame and belt segments so the 3D router keeps all circuit wires clear of them. */
export function kineticObstacleSegments(builtKinetic: BuiltKinetic): FrameSegment[] {
  const segments: FrameSegment[] = [];
  for (const st of builtKinetic.stationaryStructures) {
    const radiusMm = st.wireDiameterMm * 0.5;
    for (const poly of st.paths) {
      for (let i = 0; i < poly.length - 1; i++) {
        segments.push({ start: poly[i], end: poly[i + 1], radiusMm });
      }
    }
  }
  return segments;
}
export function sweptObbsForKinetic(builtKinetic: BuiltKinetic): PartObb[] {
  return builtKinetic.sweptBoxes.map((box, idx) => ({
    id: `$swept_${idx}`,
    pos: [0, 0, 0],
    rot: [0, 0, 0],
    matrix: IDENTITY_MAT3,
    localBody: box,
    worldBody: box,
  }));
}

/**
 * Integrates one step of the physical gravity-pendulum equation for hanging Ferris wheel gondolas
 * under angular acceleration `wheelAlphaRadPerSec2` and viscous pivot damping.
 */
export function stepGondolaPendulum(
  swingRad: number,
  swingVelRadPerSec: number,
  wheelAlphaRadPerSec2: number,
  wheelRadiusMm: number,
  gondolaDropMm: number,
  dtSec: number,
): { swingRad: number; swingVelRadPerSec: number } {
  const clampedDt = Math.min(0.05, Math.max(0, dtSec));
  if (clampedDt <= 0) return { swingRad, swingVelRadPerSec };
  const effectiveLengthM = Math.max(0.008, (gondolaDropMm * 0.75) / 1000);
  const pivotRadiusM = wheelRadiusMm / 1000;
  const subSteps = 4;
  const h = clampedDt / subSteps;
  let phi = swingRad;
  let omega = swingVelRadPerSec;
  const maxSwing = (24 * Math.PI) / 180;

  for (let i = 0; i < subSteps; i++) {
    const accel =
      -(GRAVITY_M_PER_S2 / effectiveLengthM) * Math.sin(phi) -
      ((wheelAlphaRadPerSec2 * pivotRadiusM) / effectiveLengthM) * Math.cos(phi) -
      3.2 * omega;
    omega += accel * h;
    phi += omega * h;
    if (phi > maxSwing) { phi = maxSwing; omega *= -0.25; }
    if (phi < -maxSwing) { phi = -maxSwing; omega *= -0.25; }
  }
  return { swingRad: phi, swingVelRadPerSec: omega };
}
