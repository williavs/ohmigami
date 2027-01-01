// The colour of a wire as the builder sees it: plus red, ground and motor return black, bare signal wire brass,
// signal wire inside a servo cable orange. A bare brass frame that feeds lights keeps its brass with a tinge of red where
// it carries plus and of black where it is ground, so the way to the lights can be followed.
// Motor return is black but is NOT ground: joined to ground it would bypass the speed board, so its net kind stays 'signal'.
import type { KineticWireMaterial } from './kinetic/types.ts';
import type { Built, Net } from './types.ts';

export type WireColour = 'red' | 'black' | 'brass' | 'orange' | 'red brass' | 'black brass';

/** Plus after the fuse, on its way to a turning frame. */
const FUSED_PLUS_RE = /^(wheel|rotor)_plus$/;
const MOTOR_RETURN_RE = /(^|_)m_(drain|ret)$/;

export function wireColour(net: Pick<Net, 'name' | 'kind' | 'insulated'>): WireColour {
  if (net.kind === 'gnd' || MOTOR_RETURN_RE.test(net.name)) return 'black';
  if (net.kind === 'pwr' || net.insulated || FUSED_PLUS_RE.test(net.name)) return 'red';
  return 'brass';
}

/** The colour of a sculpture's own frame wires, by the net they carry. Frames that carry no plus stay plain brass: their
 *  ground feeds nothing, so a tinge would say nothing. */
export function frameColours(built: Pick<Built, 'nets' | 'kinetic'>) {
  const frames = built.kinetic ? [...built.kinetic.stationaryStructures, ...built.kinetic.restPose.movingBodies] : [];
  const isPlus = (netName: string | null | undefined) => Boolean(netName && FUSED_PLUS_RE.test(netName));
  const grounds = new Set(built.nets.filter(net => net.kind === 'gnd').map(net => net.name));
  const feedsLights = frames.some(frame => isPlus(frame.netName));
  return ({ netName, material }: { netName?: string | null; material?: KineticWireMaterial }): WireColour => {
    if (isPlus(netName)) return 'red brass';
    if (material === 'gnd' || (feedsLights && netName && grounds.has(netName))) return 'black brass';
    return 'brass';
  };
}
