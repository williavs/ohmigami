// Handover between the studio and guide.html through sessionStorage (never through the URL: a circuit is private).
// Carries both the spec and the exact full Built currently shown on screen so the guide prints the same wires.
import type { Built, Spec } from '../types.ts';

export const GUIDE_SPEC_KEY = 'wire-studio-guide-spec';
export const GUIDE_BUILT_KEY = 'wire-studio-guide-built';

function specSnapshotKey(spec: Spec): string {
  return JSON.stringify({
    parts: spec.parts.map(p => ({ id: p.id, type: p.type, pos: p.pos, rot: p.rot ?? [0, 0, 0] })),
    nets: spec.nets.map(n => ({ name: n.name, pins: n.pins, insulated: Boolean(n.insulated) })),
    dia: spec.defaults?.wire_dia_mm ?? 1,
    style: spec.config?.style ?? 'minimal',
    kinetic: spec.kinetic ?? null,
  });
}

export function packGuideBuilt(spec: Spec, built: Built): string {
  return JSON.stringify({ key: specSnapshotKey(spec), built });
}

export function unpackGuideBuilt(spec: Spec, raw: string | null): Built | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { key?: string; built?: Built };
    if (!parsed || parsed.key !== specSnapshotKey(spec) || !parsed.built) return undefined;
    if (!Array.isArray(parsed.built.parts) || !Array.isArray(parsed.built.nets)) return undefined;
    return parsed.built;
  } catch {
    return undefined;
  }
}
