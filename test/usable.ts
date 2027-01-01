// nice -n 10 node test/usable.ts [part/total]
// For EVERY usable ('works') part in the catalog, builds one circuit through the page's own path
// (planCircuit -> layoutBatch) and requires 0 faults, 0 dangers, 0 unknown pins, and 0 weak controls.
// Prints usable count per kind (before: 29 -> after: actual proven count).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_SEED_BUDGET_MS, KEEP_SEARCHING_MS, LAYOUTS_PER_BATCH, layoutBatch } from '../src/make/layout.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import type { PartMesh, Parts } from '../src/types.ts';
import { classifyCatalog, planCircuit, type PickItem } from '../src/wiring/index.ts';

function parseShard(arg: string | undefined): { part: number; total: number } {
  if (!arg) return { part: 1, total: 1 };
  const match = arg.match(/^(\d+)\/(\d+)$/);
  assert.ok(match, `Invalid shard "${arg}". Expected e.g. 1/4.`);
  const part = Number(match[1]);
  const total = Number(match[2]);
  assert.ok(total >= 1 && part >= 1 && part <= total, `Shard ${part}/${total} out of range.`);
  return { part, total };
}

const ownMetas: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const libMetas: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const catalog = buildCatalog(ownMetas, libMetas);
const summary = classifyCatalog(catalog);

const meshes: Record<string, PartMesh> = {};
function meshesFor(spec: { parts: { type: string }[] }): Record<string, PartMesh> {
  for (const part of spec.parts) {
    if (meshes[part.type]) continue;
    const entry = catalog.byId[part.type];
    if (!entry) continue;
    const raw = fs.readFileSync(`public/${entry.source}/${entry.meshFile}`);
    meshes[part.type] = decodePartMesh(
      raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer,
      entry.meta,
    );
  }
  return meshes;
}

const shard = parseShard(process.argv[2]);
const usableEntries = catalog.entries.filter(e => summary.byId[e.id].status === 'works');
const selected = usableEntries.filter((_, idx) => (idx % shard.total) + 1 === shard.part);

if (shard.part === 1) {
  const byKind: Record<string, number> = {};
  for (const e of usableEntries) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
  const rows = Object.entries(byKind)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k}=${n}`)
    .join(', ');
  console.log(`usable parts: before=29 -> after=${usableEntries.length} (${rows})`);
  assert.ok(usableEntries.length >= 150, `expected >= 150 usable parts, got ${usableEntries.length}`);
}

for (const entry of selected) {
  const info = summary.byId[entry.id];
  const picks: PickItem[] =
    info.isBoard || info.family === 'battery-coin' || info.family === 'ic-ne555'
      ? [{ type: entry.id, count: 1 }]
      : [{ type: 'kc-pico-2-w', count: 1 }, { type: entry.id, count: 1 }];

  const planned = planCircuit(picks, catalog.metas);
  assert.equal(planned.ok, true, `${entry.id}: planCircuit refused: ${planned.ok ? '' : planned.error}`);
  if (!planned.ok) continue;

  const laid = layoutBatch(planned.spec, catalog.metas, meshesFor(planned.spec), {
    baseSeed: 1,
    count: LAYOUTS_PER_BATCH,
    budgetMs: DEFAULT_SEED_BUDGET_MS,
    earlyStop: true,
    keepSearchingMs: KEEP_SEARCHING_MS,
  });
  assert.ok(
    laid.clean.length > 0,
    `${entry.id}: no clean layout within ${KEEP_SEARCHING_MS} ms after ${laid.tried.length} seeds (page never shows it)`,
  );
  const best = laid.clean[0] ?? laid.best;
  assert.equal(best.built.faults.filter(f => f.kind === 'unknown').length, 0, `${entry.id}: unknown pins`);
  assert.equal(best.dangers, 0, `${entry.id}: dangers: ${best.dangerMessages.join('; ')}`);
  assert.equal(
    best.faults,
    0,
    `${entry.id}: ${best.faults} faults (${best.built.faults.slice(0, 2).map(f => f.text).join(' | ')})`,
  );
  assert.equal(
    best.weakControls,
    0,
    `${entry.id}: ${best.weakControls} weak control(s): ${best.weakMessages.join('; ')}`,
  );
}

console.log(
  `usable (${shard.part}/${shard.total}): ${selected.length} usable parts passed (0 faults, 0 dangers, 0 unknown pins, 0 weak controls)`,
);
