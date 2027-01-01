// Pure mapping from engine faults and danger warnings to the status wire model.
// No DOM, no Three.js: only Built and Fault as typed in src/types.ts.
import type { Built, Fault, V3 } from '../types.ts';

export const MAX_INDIVIDUAL_GAPS = 12;

export type WireGap = {
  id: string;
  index: number;
  count: number;
  collapsed: boolean;
  label: string;
  faults: Fault[];
  at?: V3;
  parts: string[];
};

export type WireStatus = {
  state: 'clean' | 'fault' | 'danger' | 'checking' | 'unfinished';
  checking: boolean;
  timedOut: boolean;
  lampLit: boolean;
  wireColor: 'brass' | 'fault';
  faultCount: number;
  dangerCount: number;
  dangers: string[];
  gaps: WireGap[];
  collapsed: boolean;
  showFixIt: boolean;
  primaryAction: 'fix' | 'guide';
  summary: string;
};

function stableFaultId(fault: Fault, occurrence: number): string {
  const parts = fault.parts.join(',');
  const nets = fault.nets.join(',');
  return `${fault.kind}|${parts}|${nets}|${fault.text}#${occurrence}`;
}

export function wireStatus(
  built: Pick<Built, 'faults' | 'timedOut'> & Partial<Pick<Built, 'closeRuns'>>,
  dangerMessages: readonly string[] = [],
  options: { checking?: boolean } = {},
): WireStatus {
  const checking = Boolean(options.checking);
  const timedOut = Boolean(built.timedOut) && !checking;
  const faults = built.faults;
  const faultCount = faults.length;
  const dangers = [...dangerMessages];
  const dangerCount = dangers.length;
  const hasDanger = dangerCount > 0;
  const collapsed = faultCount > MAX_INDIVIDUAL_GAPS;

  let gaps: WireGap[];
  if (faultCount === 0) {
    gaps = [];
  } else if (collapsed) {
    gaps = [{
      id: 'collapsed',
      index: 0,
      count: faultCount,
      collapsed: true,
      label: `${faultCount} faults`,
      faults: [...faults],
      at: faults.find(fault => fault.at)?.at,
      parts: [...new Set(faults.flatMap(fault => fault.parts))],
    }];
  } else {
    const seen = new Map<string, number>();
    gaps = faults.map((fault, index) => {
      const signature = `${fault.kind}|${fault.parts.join(',')}|${fault.nets.join(',')}|${fault.text}`;
      const occurrence = seen.get(signature) ?? 0;
      seen.set(signature, occurrence + 1);
      return {
        id: stableFaultId(fault, occurrence),
        index,
        count: 1,
        collapsed: false,
        label: fault.text,
        faults: [fault],
        at: fault.at,
        parts: [...fault.parts],
      };
    });
  }

  const state: WireStatus['state'] = hasDanger
    ? 'danger'
    : timedOut
      ? 'unfinished'
      : faultCount > 0
        ? 'fault'
        : checking
          ? 'checking'
          : 'clean';
  const faultText = faultCount === 1 ? '1 fault' : `${faultCount} faults`;
  const summary = timedOut
    ? (hasDanger
      ? (faultCount > 0 ? `Danger: not finished (${faultText})` : 'Danger: not finished')
      : (faultCount > 0 ? `Not finished (${faultText})` : 'Not finished'))
    : checking
      ? (hasDanger
        ? (faultCount > 0 ? `Danger: ${faultText}, still checking` : 'Danger: do not build this, still checking')
        : (faultCount > 0 ? `${faultText}, still checking` : 'Still checking...'))
      : (hasDanger
        ? (faultCount > 0 ? `Danger: ${faultText}` : 'Danger: do not build this')
        : (faultCount > 0 ? faultText : 'No faults found'));

  const hasWidenableCloseRun = (built.closeRuns ?? []).some(run => run.lengthMm >= 5.0 || run.overhang);

  return {
    state,
    checking,
    timedOut,
    lampLit: !checking && !timedOut && state === 'clean',
    wireColor: hasDanger || timedOut ? 'fault' : 'brass',
    faultCount,
    dangerCount,
    dangers,
    gaps,
    collapsed,
    showFixIt: faultCount > 0 || timedOut || hasWidenableCloseRun,
    primaryAction: faultCount > 0 || timedOut ? 'fix' : 'guide',
    summary,
  };
}

/** 3D point to turn the camera toward when a gap is tapped. */
export function faultTarget(gap: WireGap, built: Pick<Built, 'parts'>): V3 | undefined {
  if (gap.at) return gap.at;
  const matched = built.parts.filter(part => gap.parts.includes(part.id));
  if (!matched.length) return undefined;
  let sumX = 0, sumY = 0, sumZ = 0;
  for (const part of matched) {
    const [x0, x1, y0, y1, z0, z1] = part.box;
    sumX += (x0 + x1) / 2;
    sumY += (y0 + y1) / 2;
    sumZ += (z0 + z1) / 2;
  }
  return [sumX / matched.length, sumY / matched.length, sumZ / matched.length];
}
