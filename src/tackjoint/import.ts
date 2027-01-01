// Imports a Tackjoint (.perfboard.json) project into a Wire Studio Spec.
// Maps parts strictly by their Tackjoint shelf id (`source`); never replaces missing parts silently,
// keeps every connection among mapped parts, and names every unmapped part in a plain sentence.
import { UNPROVEN_PARTS } from '../checks/unproven.ts';
import { syncLibraryMetadata } from '../shelf/swaps.ts';
import type { PartsCatalog } from '../parts-library.ts';
import type { Spec, SpecNet, SpecPart } from '../types.ts';

export type TackjointRawPart = {
  label?: string;
  kind?: string;
  source?: string;
  [k: string]: unknown;
};

export type TackjointRawProject = {
  format: 'perfboard-project';
  v?: number;
  id?: string;
  name?: string;
  parts: Record<string, TackjointRawPart>;
  nets: Record<string, string[]>;
  [k: string]: unknown;
};

export type UnmappedTackjointPart = {
  id: string;
  label: string;
  source: string | undefined;
};

export type TackjointImportResult =
  | {
      ok: true;
      spec: Spec;
      projectName: string;
      mappedPartIds: string[];
      unmappedParts: UnmappedTackjointPart[];
      unmappedSentence: string;
    }
  | {
      ok: false;
      error: string;
      unmappedParts: UnmappedTackjointPart[];
      unmappedSentence: string;
    };

export function isTackjointProject(data: unknown): data is TackjointRawProject {
  if (!data || typeof data !== 'object') return false;
  const candidate = data as Record<string, unknown>;
  return (
    candidate.format === 'perfboard-project' &&
    typeof candidate.parts === 'object' &&
    candidate.parts !== null &&
    !Array.isArray(candidate.parts) &&
    typeof candidate.nets === 'object' &&
    candidate.nets !== null &&
    !Array.isArray(candidate.nets)
  );
}

function formatUnmappedSentence(unmapped: UnmappedTackjointPart[]): string {
  if (unmapped.length === 0) return '';
  const names = unmapped.map(p => (p.source ? `${p.label} (${p.id}, ${p.source})` : `${p.label} (${p.id})`));
  return `Left out ${unmapped.length} part${unmapped.length === 1 ? '' : 's'} with no 3D model here: ${names.join(', ')}.`;
}

export function importTackjointProject(raw: unknown, catalog: PartsCatalog): TackjointImportResult {
  if (!isTackjointProject(raw)) {
    return {
      ok: false,
      error: 'That file is not a Tackjoint perfboard project.',
      unmappedParts: [],
      unmappedSentence: '',
    };
  }

  const projectName = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Tackjoint circuit';
  const mappedParts: SpecPart[] = [];
  const mappedById = new Map<string, Set<string>>();
  const unmappedParts: UnmappedTackjointPart[] = [];

  for (const [partId, rawPart] of Object.entries(raw.parts)) {
    const label = typeof rawPart?.label === 'string' && rawPart.label.trim() ? rawPart.label.trim() : partId;
    const source = typeof rawPart?.source === 'string' && rawPart.source.trim() ? rawPart.source.trim() : undefined;
    const entry = source && !UNPROVEN_PARTS[source] ? catalog.byId[source] : undefined;

    if (!entry) {
      unmappedParts.push({ id: partId, label, source });
      continue;
    }

    const validPins = new Set(entry.meta.pins.map(([pinName]) => pinName));
    mappedById.set(partId, validPins);
    mappedParts.push({
      id: partId,
      type: entry.id,
      pos: [0, 0, 0],
      rot: [0, 0, 360],
      label,
      ...(entry.source === 'lib' ? { part_source: 'library' as const } : {}),
    });
  }

  const unmappedSentence = formatUnmappedSentence(unmappedParts);
  if (mappedParts.length === 0) {
    return {
      ok: false,
      error: `None of the parts in "${projectName}" have a 3D model here yet. ${unmappedSentence}`.trim(),
      unmappedParts,
      unmappedSentence,
    };
  }

  const nets: SpecNet[] = [];
  for (const [netName, refs] of Object.entries(raw.nets)) {
    if (!Array.isArray(refs)) continue;
    const keptPins: [string, string][] = [];
    for (const ref of refs) {
      if (typeof ref !== 'string') continue;
      const dot = ref.indexOf('.');
      if (dot <= 0) continue;
      const partId = ref.slice(0, dot);
      const pinName = ref.slice(dot + 1);
      const knownPins = mappedById.get(partId);
      if (knownPins?.has(pinName)) {
        keptPins.push([partId, pinName]);
      }
    }
    if (keptPins.length >= 2) {
      nets.push({ name: netName, pins: keptPins });
    }
  }

  const spec = syncLibraryMetadata(
    {
      title: projectName,
      defaults: { wire_dia_mm: 1.0, lead_len_mm: 5.0 },
      config: { placed: false, style: 'minimal' },
      parts: mappedParts,
      nets,
    },
    catalog,
  );

  return {
    ok: true,
    spec,
    projectName,
    mappedPartIds: mappedParts.map(p => p.id),
    unmappedParts,
    unmappedSentence,
  };
}
