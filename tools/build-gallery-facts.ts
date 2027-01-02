// Generates src/hud/gallery-facts.json from public/ready/*.json using the real engine.
// Derives group ('desk' vs 'showpieces'), order (fewest parts first), part count,
// real outer size in cm (parts + brass, never the wooden base), and plain power words.
// Usage: node tools/build-gallery-facts.ts
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, styleSuitability } from '../src/engine/index.ts';
import { detectCurrentPowerChoice } from '../src/generate/power-swap.ts';
import { kineticExtraPartTypes } from '../src/kinetic/index.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import { headerMeshIdsForSpec } from '../src/shelf/headers.ts';
import type { Built, PartMesh, Parts, RouterStyle, Spec } from '../src/types.ts';

export type GalleryGroup = 'desk' | 'showpieces';

export type GalleryFact = {
  slug: string;
  group: GalleryGroup;
  parts: number;
  sizeCm: [number, number, number];
  power: string;
};

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function powerLabelForSpec(spec: Spec): string {
  const choice = detectCurrentPowerChoice(spec);
  switch (choice) {
    case 'usb-5v-limited':
    case 'board-usb':
      return 'USB';
    case '18650-protected-5v':
    case '18650-bare':
      return '18650 battery';
    case 'coin-3v':
      return 'Coin cell';
    case 'aa-2x-3v':
      return 'AA batteries';
    default:
      if (spec.parts.some(p => /18650/i.test(p.type))) return '18650 battery';
      if (spec.parts.some(p => /usbc|usb|pico|feather|qtpy|itsy|kb2040/i.test(p.type))) return 'USB';
      if (spec.parts.some(p => /keystone-10|keystone-500/i.test(p.type))) return 'Coin cell';
      return 'External power';
  }
}

/** Real outer size (width, depth, height) in cm of the parts plus brass, never the wooden base. */
export function measureBuiltSizeCm(built: Built): [number, number, number] {
  let x0 = Infinity, x1 = -Infinity;
  let y0 = Infinity, y1 = -Infinity;
  let z0 = Infinity, z1 = -Infinity;
  const add = (x: number, y: number, z: number, radius = 0) => {
    if (x - radius < x0) x0 = x - radius;
    if (x + radius > x1) x1 = x + radius;
    if (y - radius < y0) y0 = y - radius;
    if (y + radius > y1) y1 = y + radius;
    if (z - radius < z0) z0 = z - radius;
    if (z + radius > z1) z1 = z + radius;
  };

  for (const part of built.parts) {
    add(part.box[0], part.box[2], part.box[4]);
    add(part.box[1], part.box[3], part.box[5]);
  }
  for (const net of built.nets) {
    const r = net.dia / 2;
    for (const poly of net.paths) for (const pt of poly) add(pt[0], pt[1], pt[2], r);
  }
  for (const sup of built.supports) {
    const r = sup.dia / 2;
    for (const poly of sup.paths) for (const pt of poly) add(pt[0], pt[1], pt[2], r);
  }
  if (built.kinetic) {
    for (const grp of built.kinetic.stationaryStructures) {
      const r = grp.wireDiameterMm / 2;
      for (const poly of grp.paths) for (const pt of poly) add(pt[0], pt[1], pt[2], r);
    }
    for (const sw of built.kinetic.softWires) {
      for (const poly of sw.paths) for (const pt of poly) add(pt[0], pt[1], pt[2], 0.5);
    }
    for (const body of built.kinetic.restPose.movingBodies) {
      const r = body.wireDiameterMm / 2;
      for (const poly of body.paths) for (const pt of poly) add(pt[0], pt[1], pt[2], r);
    }
  }
  if (!Number.isFinite(x0)) return [1, 1, 1];
  return [
    Math.max(1, Math.round((x1 - x0) / 10)),
    Math.max(1, Math.round((y1 - y0) / 10)),
    Math.max(1, Math.round((z1 - z0) / 10)),
  ];
}

export function computeGalleryFacts(
  styleBySlug: Readonly<Record<string, RouterStyle>> = {},
  rootDir = REPO_ROOT,
): GalleryFact[] {
  const own: Parts = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/parts/index.json'), 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/lib/index.json'), 'utf8'));
  const catalog = buildCatalog(own, lib);
  const readyIndex: { name: string }[] = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'public/ready/index.json'), 'utf8'),
  );

  const meshes: Record<string, PartMesh> = {};
  const ensureMeshes = (spec: Spec) => {
    const ids = new Set<string>([
      ...spec.parts.map(p => p.type),
      ...headerMeshIdsForSpec(spec, catalog.metas),
      ...kineticExtraPartTypes(spec.kinetic),
    ]);
    for (const id of ids) {
      if (meshes[id]) continue;
      const entry = catalog.byId[id];
      if (!entry) continue;
      const binPath = path.join(rootDir, entry.source === 'lib' ? `public/lib/${id}.bin` : `public/parts/${id}.bin`);
      if (!fs.existsSync(binPath)) continue;
      const raw = fs.readFileSync(binPath);
      meshes[id] = decodePartMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), entry.meta);
    }
  };

  const facts: GalleryFact[] = [];
  for (const entry of readyIndex) {
    const specPath = path.join(rootDir, 'public/ready', `${entry.name}.json`);
    const raw: Spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
    const group: GalleryGroup = raw.kinetic ? 'showpieces' : 'desk';
    const tileStyle = styleBySlug[entry.name];
    const measureStyle: RouterStyle =
      tileStyle && !raw.kinetic && styleSuitability(raw, catalog.metas, tileStyle).ok
        ? tileStyle
        : ((raw.config?.style as RouterStyle | undefined) ?? 'minimal');
    const spec: Spec = { ...raw, config: { ...raw.config, style: measureStyle } };
    ensureMeshes(spec);
    const built = build(spec, catalog.metas, { meshes, mode: 'full', arrange: false });
    facts.push({
      slug: entry.name,
      group,
      parts: raw.parts.length,
      sizeCm: measureBuiltSizeCm(built),
      power: powerLabelForSpec(raw),
    });
  }

  const groupRank = (g: GalleryGroup) => (g === 'desk' ? 0 : 1);
  facts.sort((a, b) => {
    const gDiff = groupRank(a.group) - groupRank(b.group);
    if (gDiff !== 0) return gDiff;
    if (a.parts !== b.parts) return a.parts - b.parts;
    const areaA = a.sizeCm[0] * a.sizeCm[1];
    const areaB = b.sizeCm[0] * b.sizeCm[1];
    if (areaA !== areaB) return areaA - areaB;
    return a.slug.localeCompare(b.slug);
  });

  return facts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { GALLERY_TILES } = await import('../src/hud/welcome.ts');
  const styleBySlug = Object.fromEntries(GALLERY_TILES.map(t => [t.slug, t.style])) as Record<string, RouterStyle>;
  const facts = computeGalleryFacts(styleBySlug);
  const outPath = path.join(REPO_ROOT, 'src/hud/gallery-facts.json');
  fs.writeFileSync(outPath, `${JSON.stringify(facts, null, 2)}\n`, 'utf8');
  console.log(`Wrote ${facts.length} gallery facts to ${path.relative(REPO_ROOT, outPath)}`);
}
