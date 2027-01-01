// Pieces of one net that the layout draws partly inside each other. No short, but two real wires need two places.
import { dot, len, sub } from '../checks/beams.ts';
import type { V3 } from '../types.ts';
import type { Piece } from './pieces.ts';
import { cross, plus, times, unit } from './vector.ts';

const WORTH_SAYING_MM = 1;
const PARALLEL_WITHIN = 0.01;               // sine of the angle between them
export type SideBySide = { pieces: [number, number]; length: number; apart: number };

function sharedRun([a, b]: V3[], [c, d]: V3[]): { length: number; apart: number } | undefined {
  const along = unit(sub(b, a)), other = unit(sub(d, c));
  if (len(cross(along, other)) > PARALLEL_WITHIN) return undefined;
  const [from, to] = [dot(sub(c, a), along), dot(sub(d, a), along)].sort((x, y) => x - y);
  return { length: Math.min(to, len(sub(b, a))) - Math.max(from, 0), apart: len(sub(c, plus(a, times(along, dot(sub(c, a), along))))) };
}

const segmentsOf = ({ corners }: Piece) => corners.slice(1).map((corner, index) => [corners[index], corner]);

export function sideBySide(pieces: Piece[]): SideBySide[] {
  return pieces.flatMap((first, index) => pieces.slice(index + 1).filter(second => second.net === first.net && !first.solderOnly && !second.solderOnly).flatMap((second): SideBySide[] => {
    const runs = segmentsOf(first).flatMap(a => segmentsOf(second).flatMap(b => sharedRun(a, b) ?? [])).filter(({ length, apart }) => length > WORTH_SAYING_MM && apart < first.diameter - 0.01);
    return runs.length ? [{ pieces: [first.number, second.number], length: runs.reduce((sum, run) => sum + run.length, 0), apart: Math.min(...runs.map(run => run.apart)) }] : [];
  }));
}
