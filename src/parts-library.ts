// Shared catalog across public/parts (harness parts) and public/lib (imported KiCad/Tackjoint shelf).
// Loads metadata upfront and fetches each <mesh ?? id>.bin only on demand.
import { assetUrl } from './asset-url.ts';
import { UNPROVEN_PARTS } from './checks/unproven.ts';
import type { BlockOption } from './generate/index.ts';
import type { PartMesh, PartMeta, Parts } from './types.ts';

export type PartSource = 'parts' | 'lib';

export type CatalogEntry = {
  id: string;
  source: PartSource;
  name: string;
  subtitle?: string;
  kind: string;
  meta: PartMeta;
  meshFile: string;
  meshUrl: string;
  thumbUrl: string;
  credit?: string;
  stepSource?: string;
  unprovenReason?: string;
};

export type PartsCatalog = {
  entries: CatalogEntry[];
  byId: Record<string, CatalogEntry>;
  /** Combined Parts table for engine build() and searchFix(). */
  metas: Parts;
  kinds: string[];
};

/** Plain names and kinds for the 19 harness parts in public/parts/index.json. */
const OWN_PART_INFO: Readonly<Record<string, { name: string; subtitle?: string; kind: string }>> = {
  resistor: { name: 'Resistor 1/4 W', subtitle: 'Axial · 2-leg', kind: 'resistor' },
  led: { name: 'LED 5 mm red', subtitle: '5 mm · 2-leg', kind: 'led' },
  ecap: { name: 'Electrolytic cap', subtitle: 'Radial · polarized', kind: 'capacitor' },
  cerc: { name: 'Ceramic cap', subtitle: 'Disc · 2-leg', kind: 'capacitor' },
  diode: { name: 'Axial diode', subtitle: 'DO-41 · 2-leg', kind: 'diode' },
  ne555: { name: '555 timer NE555', subtitle: 'DIP-8 · NE555P', kind: 'ic' },
  npn: { name: 'NPN transistor (legacy)', subtitle: 'TO-92 · tight legs', kind: 'transistor' },
  pot: { name: 'Knob (legacy)', subtitle: '3-leg', kind: 'potentiometer' },
  button: { name: 'Push button (legacy)', subtitle: '4-leg', kind: 'switch' },
  speaker: { name: 'Speaker (legacy)', subtitle: '2-leg', kind: 'buzzer' },
  power: { name: 'Power terminal (legacy)', subtitle: '2-leg', kind: 'power' },
  pico: { name: 'Raspberry Pi Pico', subtitle: 'RP2040 · 40-pin', kind: 'board' },
  esp32c3supermini: { name: 'ESP32-C3 SuperMini', subtitle: 'Unchecked model', kind: 'board' },
  st7789: { name: 'Color screen 1.3 in', subtitle: 'ST7789 · 240x240', kind: 'display' },
  tft28: { name: 'Touch screen 2.8 in', subtitle: 'Unchecked model', kind: 'display' },
  inmp441: { name: 'Microphone INMP441', subtitle: 'I2S · 3.3 V', kind: 'sensor' },
  charger: { name: 'LiPo charger', subtitle: '5 V boost', kind: 'power' },
  ky040: { name: 'Rotary knob KY-040', subtitle: 'Unchecked model', kind: 'switch' },
  cell18650: { name: '18650 lithium cell', subtitle: 'Unchecked model', kind: 'battery' },
};

const KIND_LABELS: Readonly<Record<string, string>> = {
  resistor: 'Resistor',
  led: 'LED',
  capacitor: 'Capacitor',
  diode: 'Diode',
  ic: 'IC',
  socket: 'Socket',
  transistor: 'Transistor',
  potentiometer: 'Potentiometer',
  switch: 'Switch',
  relay: 'Relay',
  connector: 'Connector',
  terminal: 'Terminal',
  buzzer: 'Buzzer',
  crystal: 'Crystal',
  battery: 'Battery',
  display: 'Display',
  fuse: 'Fuse',
  power: 'Power',
  board: 'Board',
  sensor: 'Sensor',
};

export function formatKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? (kind.charAt(0).toUpperCase() + kind.slice(1));
}

export function decodePartMesh(buffer: ArrayBuffer, meta: PartMeta): PartMesh {
  const { verts, tris } = meta;
  return {
    pos: new Float32Array(buffer, 0, verts * 3),
    idx: new Uint32Array(buffer, verts * 12, tris * 3),
    rgb: new Uint8Array(buffer, verts * 12 + tris * 12, verts * 3),
  };
}

export function buildCatalog(ownMetas: Parts, libMetas: Parts): PartsCatalog {
  const entries: CatalogEntry[] = [];
  const byId: Record<string, CatalogEntry> = {};
  const metas: Parts = {};

  for (const [id, meta] of Object.entries(ownMetas)) {
    const info = OWN_PART_INFO[id] ?? { name: id, kind: 'other' };
    const meshStem = meta.mesh ?? id;
    const entry: CatalogEntry = {
      id,
      source: 'parts',
      name: meta.name ?? info.name,
      subtitle: meta.sub ?? info.subtitle,
      kind: meta.kind ?? info.kind,
      meta,
      meshFile: `${meshStem}.bin`,
      meshUrl: assetUrl(`parts/${meshStem}.bin`),
      thumbUrl: assetUrl(`part-thumbs/${meshStem}.png`),
      credit: meta.credit,
      stepSource: meta.source,
      unprovenReason: UNPROVEN_PARTS[id],
    };
    entries.push(entry);
    byId[id] = entry;
    metas[id] = meta;
  }

  for (const [id, meta] of Object.entries(libMetas)) {
    const meshStem = meta.mesh ?? id;
    const entry: CatalogEntry = {
      id,
      source: 'lib',
      name: meta.name ?? id,
      subtitle: meta.sub,
      kind: meta.kind ?? 'other',
      meta,
      meshFile: `${meshStem}.bin`,
      meshUrl: assetUrl(`lib/${meshStem}.bin`),
      thumbUrl: assetUrl(`part-thumbs/${meshStem}.png`),
      credit: meta.credit,
      stepSource: meta.source,
    };
    entries.push(entry);
    byId[id] = entry;
    metas[id] = meta;
  }

  const kinds = [...new Set(entries.map(entry => entry.kind))].sort((a, b) =>
    formatKindLabel(a).localeCompare(formatKindLabel(b)),
  );

  return { entries, byId, metas, kinds };
}

export async function loadCatalog(fetchChecked: (url: string) => Promise<Response>): Promise<PartsCatalog> {
  const [ownMetas, libMetas] = await Promise.all([
    fetchChecked(assetUrl('parts/index.json')).then(r => r.json() as Promise<Parts>),
    fetchChecked(assetUrl('lib/index.json')).then(r => r.json() as Promise<Parts>),
  ]);
  return buildCatalog(ownMetas, libMetas);
}

/** Lazy mesh cache: loads each <mesh ?? id>.bin only when requested and shares buffers when two parts share one .bin. */
export function createMeshLoader(
  catalog: PartsCatalog,
  fetchChecked: (url: string) => Promise<Response>,
) {
  const meshes: Record<string, PartMesh> = {};
  const inflightByUrl = new Map<string, Promise<ArrayBuffer>>();

  async function fetchBuffer(url: string): Promise<ArrayBuffer> {
    let pending = inflightByUrl.get(url);
    if (!pending) {
      pending = fetchChecked(url).then(response => response.arrayBuffer());
      inflightByUrl.set(url, pending);
      pending.catch(() => inflightByUrl.delete(url));
    }
    return pending;
  }

  async function ensureMeshes(ids: string[]): Promise<void> {
    const needed = [...new Set(ids)].filter(id => catalog.byId[id] && !meshes[id]);
    await Promise.all(needed.map(async id => {
      const entry = catalog.byId[id];
      const buffer = await fetchBuffer(entry.meshUrl);
      meshes[id] = decodePartMesh(buffer, entry.meta);
    }));
  }

  return { meshes, ensureMeshes };
}

export type CircuitUsageEntry = {
  label: string;
  partTypes: readonly string[];
};

export type UsageResolver = (entry: CatalogEntry) => string | undefined;

/** Returns the plain names of circuits and generator blocks that can use this part. Empty means "No circuit uses this yet". */
export function circuitsForPart(
  entry: CatalogEntry,
  blocks: readonly BlockOption[],
  readyCircuits: readonly CircuitUsageEntry[],
  resolveHarnessType?: UsageResolver,
): string[] {
  if (entry.unprovenReason) return [];
  const standsFor = resolveHarnessType?.(entry), types = [entry.id, ...(standsFor && !UNPROVEN_PARTS[standsFor] ? [standsFor] : [])];     // used itself, or in place of the part it can be swapped for

  const names: string[] = [];
  for (const block of blocks) {
    if (types.some(type => block.requiredPartTypes.includes(type))) {
      names.push(block.name);
    }
  }
  for (const circuit of readyCircuits) {
    if (types.some(type => circuit.partTypes.includes(type))) {
      names.push(circuit.label);
    }
  }
  return [...new Set(names)];
}
