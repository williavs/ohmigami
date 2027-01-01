// Version 0 file format for Paper-to-Brass drawings: pieces with 2D paths, raise rule, 3D pose, and turn settings.
import type { V3 } from '../types.ts';

export const FORMAT_VERSION = 0 as const;
export const DEFAULT_WIRE_DIAMETER_MM = 1.0;

export type Point2 = [number, number];
export type PathKind = 'wire' | 'light';
export const LIGHT_STICK_LENGTHS_MM = [18.5, 26, 38, 40, 68] as const;
export type LightStickLengthMm = (typeof LIGHT_STICK_LENGTHS_MM)[number];

export function nearestLightStickLengthMm(lengthMm: number): LightStickLengthMm {
  let best: LightStickLengthMm = LIGHT_STICK_LENGTHS_MM[0];
  let bestDiff = Math.abs(lengthMm - best);
  for (let i = 1; i < LIGHT_STICK_LENGTHS_MM.length; i++) {
    const candidate = LIGHT_STICK_LENGTHS_MM[i];
    const diff = Math.abs(lengthMm - candidate);
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return best;
}

export type DrawPath = {
  id: string;
  kind: PathKind;
  points: Point2[];
  closed: boolean;
  stickLengthMm?: LightStickLengthMm;
};

export type RaiseRule =
  | { mode: 'flat' }
  | { mode: 'double'; depthMm: number; taper?: number }
  | { mode: 'spin'; sides: number; axisX?: number };

export type PiecePose = {
  /** World offset in mm; pos[2] = 0 rests the piece's lowest local point on the wood table. */
  pos: V3;
  /** Euler XYZ rotation in degrees (typically 90 degree steps). */
  rot: V3;
};

export type TurnsConfig = {
  enabled: boolean;
  rpm: number;
  axis: 'normal' | 'vertical';
};

export type DrawPiece = {
  id: string;
  name: string;
  paths: DrawPath[];
  raise: RaiseRule;
  pose: PiecePose;
  turns: TurnsConfig;
};

export type BraceWire = {
  a: V3;
  b: V3;
};

export type DrawDocument = {
  version: typeof FORMAT_VERSION;
  name: string;
  wireDiameterMm: number;
  pieces: DrawPiece[];
  braces: BraceWire[];
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const asPoint2 = (raw: unknown, label: string): Point2 => {
  if (!Array.isArray(raw) || raw.length !== 2 || !isFiniteNumber(raw[0]) || !isFiniteNumber(raw[1])) {
    throw new Error(`Invalid 2D point in ${label}.`);
  }
  return [Math.round(raw[0] * 100) / 100, Math.round(raw[1] * 100) / 100];
};

const asV3 = (raw: unknown, label: string): V3 => {
  if (!Array.isArray(raw) || raw.length !== 3 || !isFiniteNumber(raw[0]) || !isFiniteNumber(raw[1]) || !isFiniteNumber(raw[2])) {
    throw new Error(`Invalid 3D point in ${label}.`);
  }
  return [
    Math.round(raw[0] * 100) / 100,
    Math.round(raw[1] * 100) / 100,
    Math.round(raw[2] * 100) / 100,
  ];
};

export function clampSides(sides: number): number {
  return Math.max(3, Math.min(24, Math.round(sides)));
}

export function clampDepth(depthMm: number): number {
  return Math.max(6, Math.min(120, Math.round(depthMm * 10) / 10));
}

function parseRaise(raw: unknown, label: string): RaiseRule {
  if (!raw || typeof raw !== 'object') throw new Error(`Missing raise rule in ${label}.`);
  const record = raw as Record<string, unknown>;
  if (record.mode === 'flat') return { mode: 'flat' };
  if (record.mode === 'double') {
    const depthMm = isFiniteNumber(record.depthMm) ? clampDepth(record.depthMm) : 20;
    const taper = isFiniteNumber(record.taper) ? Math.max(0.2, Math.min(1, record.taper)) : undefined;
    return taper !== undefined ? { mode: 'double', depthMm, taper } : { mode: 'double', depthMm };
  }
  if (record.mode === 'spin') {
    const sides = isFiniteNumber(record.sides) ? clampSides(record.sides) : 8;
    const axisX = isFiniteNumber(record.axisX) ? Math.round(record.axisX * 100) / 100 : undefined;
    return axisX !== undefined ? { mode: 'spin', sides, axisX } : { mode: 'spin', sides };
  }
  throw new Error(`Unknown raise mode in ${label}.`);
}

function parsePath(raw: unknown, index: number, pieceLabel: string): DrawPath {
  if (!raw || typeof raw !== 'object') throw new Error(`Invalid path ${index + 1} in ${pieceLabel}.`);
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `path-${index + 1}`;
  const kind: PathKind = record.kind === 'light' ? 'light' : 'wire';
  if (!Array.isArray(record.points) || record.points.length < 2) {
    throw new Error(`Path ${id} in ${pieceLabel} needs at least two points.`);
  }
  const points = record.points.map((pt, ptIdx) => asPoint2(pt, `${pieceLabel}/${id}[${ptIdx}]`));
  const closed = Boolean(record.closed) && kind === 'wire' && points.length >= 3;
  const stickLengthMm: LightStickLengthMm | undefined =
    kind === 'light'
      ? nearestLightStickLengthMm(isFiniteNumber(record.stickLengthMm) ? record.stickLengthMm : 38)
      : undefined;
  return stickLengthMm !== undefined
    ? { id, kind, points, closed, stickLengthMm }
    : { id, kind, points, closed };
}

function parsePiece(raw: unknown, index: number): DrawPiece {
  if (!raw || typeof raw !== 'object') throw new Error(`Invalid piece ${index + 1}.`);
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `piece-${index + 1}`;
  const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : `Piece ${index + 1}`;
  if (!Array.isArray(record.paths)) throw new Error(`Piece ${name} is missing its paths list.`);
  const paths = record.paths.map((item, idx) => parsePath(item, idx, name));
  const raise = parseRaise(record.raise, name);
  const poseRaw = (record.pose && typeof record.pose === 'object' ? record.pose : {}) as Record<string, unknown>;
  const pose: PiecePose = {
    pos: poseRaw.pos !== undefined ? asV3(poseRaw.pos, `${name}.pose.pos`) : [0, 0, 0],
    rot: poseRaw.rot !== undefined ? asV3(poseRaw.rot, `${name}.pose.rot`) : [0, 0, 0],
  };
  const turnsRaw = (record.turns && typeof record.turns === 'object' ? record.turns : {}) as Record<string, unknown>;
  const turns: TurnsConfig = {
    enabled: Boolean(turnsRaw.enabled),
    rpm: isFiniteNumber(turnsRaw.rpm) ? Math.max(5, Math.min(120, turnsRaw.rpm)) : 30,
    axis: turnsRaw.axis === 'vertical' ? 'vertical' : 'normal',
  };
  return { id, name, paths, raise, pose, turns };
}

export function cloneDocument(document: DrawDocument): DrawDocument {
  return JSON.parse(JSON.stringify(document)) as DrawDocument;
}

export function saveDrawing(document: DrawDocument): string {
  const clean: DrawDocument = {
    version: FORMAT_VERSION,
    name: document.name || 'Untitled drawing',
    wireDiameterMm: Math.max(1.0, Math.min(3.0, Math.round(document.wireDiameterMm * 100) / 100)),
    pieces: document.pieces.map(piece => ({
      id: piece.id,
      name: piece.name,
      paths: piece.paths.map(path => ({
        id: path.id,
        kind: path.kind,
        points: path.points.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100] as Point2),
        closed: path.closed,
        ...(path.stickLengthMm !== undefined ? { stickLengthMm: path.stickLengthMm } : {}),
      })),
      raise: piece.raise.mode === 'flat'
        ? { mode: 'flat' }
        : piece.raise.mode === 'double'
          ? {
              mode: 'double',
              depthMm: clampDepth(piece.raise.depthMm),
              ...(piece.raise.taper !== undefined ? { taper: piece.raise.taper } : {}),
            }
          : {
              mode: 'spin',
              sides: clampSides(piece.raise.sides),
              ...(piece.raise.axisX !== undefined ? { axisX: Math.round(piece.raise.axisX * 100) / 100 } : {}),
            },
      pose: {
        pos: [
          Math.round(piece.pose.pos[0] * 100) / 100,
          Math.round(piece.pose.pos[1] * 100) / 100,
          Math.round(piece.pose.pos[2] * 100) / 100,
        ],
        rot: [
          Math.round(piece.pose.rot[0] * 100) / 100,
          Math.round(piece.pose.rot[1] * 100) / 100,
          Math.round(piece.pose.rot[2] * 100) / 100,
        ],
      },
      turns: {
        enabled: Boolean(piece.turns.enabled),
        rpm: piece.turns.rpm,
        axis: piece.turns.axis,
      },
    })),
    braces: (document.braces ?? []).map(brace => ({
      a: [
        Math.round(brace.a[0] * 100) / 100,
        Math.round(brace.a[1] * 100) / 100,
        Math.round(brace.a[2] * 100) / 100,
      ],
      b: [
        Math.round(brace.b[0] * 100) / 100,
        Math.round(brace.b[1] * 100) / 100,
        Math.round(brace.b[2] * 100) / 100,
      ],
    })),
  };
  return JSON.stringify(clean, null, 2);
}

export function openDrawing(jsonText: string): DrawDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Drawing file must be a JSON object.');
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== FORMAT_VERSION) {
    throw new Error(`Unsupported drawing version ${String(record.version)} (expected ${FORMAT_VERSION}).`);
  }
  if (!Array.isArray(record.pieces)) {
    throw new Error('Drawing file is missing its pieces list.');
  }
  const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : 'Opened drawing';
  const wireDiameterMm = isFiniteNumber(record.wireDiameterMm)
    ? Math.max(1.0, Math.min(3.0, Math.round(record.wireDiameterMm * 100) / 100))
    : DEFAULT_WIRE_DIAMETER_MM;
  const pieces = record.pieces.map((item, idx) => parsePiece(item, idx));
  const braces: BraceWire[] = Array.isArray(record.braces)
    ? record.braces.map((item, idx) => {
        if (!item || typeof item !== 'object') throw new Error(`Invalid brace ${idx + 1}.`);
        const b = item as Record<string, unknown>;
        return { a: asV3(b.a, `braces[${idx}].a`), b: asV3(b.b, `braces[${idx}].b`) };
      })
    : [];
  return { version: FORMAT_VERSION, name, wireDiameterMm, pieces, braces };
}

export function createEmptyPiece(id: string, name: string): DrawPiece {
  return {
    id,
    name,
    paths: [],
    raise: { mode: 'flat' },
    pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
    turns: { enabled: false, rpm: 30, axis: 'normal' },
  };
}
