// node test/hud.ts: status wire gap logic (0, 1, 12, 13 faults, danger)
// and >= 4.5:1 WCAG text contrast in all four rooms from the real colour values.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APP_NAME } from '../src/brand.ts';
import { STYLE_OPTIONS } from '../src/engine/index.ts';
import { ROOM_NAMES, ROOMS, contrastRatio, relativeLuminance } from '../src/hud/rooms.ts';
import { MAX_INDIVIDUAL_GAPS, faultTarget, wireStatus } from '../src/hud/status.ts';
import {
  GALLERY_FACTS,
  GALLERY_FACTS_BY_SLUG,
  GALLERY_GROUPS,
  GALLERY_TILES,
  WELCOME_HERO,
  formatGalleryFacts,
  groupGalleryTiles,
} from '../src/hud/welcome.ts';
import { buildCatalog } from '../src/parts-library.ts';
import { comparePartsForDisplay, oneSentenceReason, plainPartLabel } from '../src/parts-list.ts';
import { classifyCatalog } from '../src/wiring/index.ts';
import { computeGalleryFacts } from '../tools/build-gallery-facts.ts';
import type { Built, Fault, Parts, RouterStyle, Spec } from '../src/types.ts';

const MIN_CONTRAST = 4.5;

function makeFault(index: number, withAt = true): Fault {
  return {
    kind: 'short',
    text: `Wire ${index + 1} touches ground near R${index + 1}.`,
    nets: [`n${index + 1}`, 'gnd'],
    parts: [`r${index + 1}`],
    ...(withAt ? { at: [index * 5, 2, 10] } : {}),
  };
}

function builtWith(faults: Fault[]): Pick<Built, 'faults' | 'parts'> {
  return {
    faults,
    parts: faults.map((fault, index) => ({
      id: fault.parts[0] ?? `p${index}`,
      type: 'resistor',
      pos: [index * 10, 0, 0],
      rot: [0, 0, 0],
      box: [index * 10 - 2, index * 10 + 2, -2, 2, 0, 6],
    })),
  };
}

// 0 faults, no danger: unbroken wire, lit lamp, Fix it hidden, Guide is primary.
{
  const status = wireStatus(builtWith([]));
  assert.equal(status.state, 'clean');
  assert.equal(status.lampLit, true);
  assert.equal(status.wireColor, 'brass');
  assert.equal(status.gaps.length, 0);
  assert.equal(status.collapsed, false);
  assert.equal(status.showFixIt, false);
  assert.equal(status.primaryAction, 'guide');
  assert.equal(status.summary, 'No faults found');
}

// 1 fault: 1 individual gap, lamp off, brass wire, Fix it shown and primary.
{
  const fault = makeFault(0);
  const status = wireStatus(builtWith([fault]));
  assert.equal(status.state, 'fault');
  assert.equal(status.lampLit, false);
  assert.equal(status.wireColor, 'brass');
  assert.equal(status.gaps.length, 1);
  assert.equal(status.collapsed, false);
  assert.equal(status.gaps[0].count, 1);
  assert.equal(status.gaps[0].label, fault.text);
  assert.deepEqual(status.gaps[0].at, fault.at);
  assert.equal(status.showFixIt, true);
  assert.equal(status.primaryAction, 'fix');
  assert.equal(status.summary, '1 fault');
}

// 12 faults: 12 individual gaps (exact threshold), unique IDs even with identical text.
{
  const faults = Array.from({ length: MAX_INDIVIDUAL_GAPS }, (_, index) => makeFault(index));
  const status = wireStatus(builtWith(faults));
  assert.equal(status.state, 'fault');
  assert.equal(status.lampLit, false);
  assert.equal(status.wireColor, 'brass');
  assert.equal(status.collapsed, false);
  assert.equal(status.gaps.length, 12);
  assert.equal(new Set(status.gaps.map(gap => gap.id)).size, 12);
  assert.equal(status.summary, '12 faults');

  const duplicate = makeFault(0);
  const dupStatus = wireStatus(builtWith([duplicate, duplicate]));
  assert.equal(dupStatus.gaps.length, 2);
  assert.notEqual(dupStatus.gaps[0].id, dupStatus.gaps[1].id, 'duplicate fault texts must get distinct gap ids');
}

// 13 faults: collapsed to one long gap carrying the count.
{
  const faults = Array.from({ length: MAX_INDIVIDUAL_GAPS + 1 }, (_, index) => makeFault(index));
  const status = wireStatus(builtWith(faults));
  assert.equal(status.state, 'fault');
  assert.equal(status.lampLit, false);
  assert.equal(status.wireColor, 'brass');
  assert.equal(status.collapsed, true);
  assert.equal(status.gaps.length, 1);
  assert.equal(status.gaps[0].collapsed, true);
  assert.equal(status.gaps[0].count, 13);
  assert.equal(status.gaps[0].faults.length, 13);
  assert.equal(status.showFixIt, true);
  assert.equal(status.summary, '13 faults');
}

// Danger: wire turns red, lamp stays off even with 0 faults, plain warning text preserved.
{
  const dangerOnly = wireStatus(builtWith([]), ['A bare lithium cell has no protection.']);
  assert.equal(dangerOnly.state, 'danger');
  assert.equal(dangerOnly.lampLit, false);
  assert.equal(dangerOnly.wireColor, 'fault');
  assert.equal(dangerOnly.gaps.length, 0);
  assert.equal(dangerOnly.dangers.length, 1);
  assert.equal(dangerOnly.showFixIt, false);
  assert(dangerOnly.summary.includes('Danger'));

  const dangerWithFaults = wireStatus(builtWith([makeFault(0), makeFault(1)]), ['A power wire is shorted to ground.']);
  assert.equal(dangerWithFaults.state, 'danger');
  assert.equal(dangerWithFaults.lampLit, false);
  assert.equal(dangerWithFaults.wireColor, 'fault');
  assert.equal(dangerWithFaults.gaps.length, 2);
  assert.equal(dangerWithFaults.showFixIt, true);

  const dangerCollapsed = wireStatus(
    builtWith(Array.from({ length: 14 }, (_, index) => makeFault(index))),
    ['A power wire is shorted to ground.'],
  );
  assert.equal(dangerCollapsed.state, 'danger');
  assert.equal(dangerCollapsed.wireColor, 'fault');
  assert.equal(dangerCollapsed.collapsed, true);
  assert.equal(dangerCollapsed.gaps.length, 1);
  assert.equal(dangerCollapsed.gaps[0].count, 14);
}

// Camera focus point: uses fault.at when present, else falls back to part box centre.
{
  const withPoint = builtWith([makeFault(0, true)]);
  const statusWithPoint = wireStatus(withPoint);
  assert.deepEqual(faultTarget(statusWithPoint.gaps[0], withPoint), [0, 2, 10]);

  const withoutPoint = builtWith([makeFault(1, false)]);
  const statusWithoutPoint = wireStatus(withoutPoint);
  assert.deepEqual(faultTarget(statusWithoutPoint.gaps[0], withoutPoint), [0, 0, 3]);
}

// Room colours: verify src/style.css matches ROOMS and every text colour passes >= 4.5:1 contrast.
const css = fs.readFileSync('src/style.css', 'utf8');
assert(!/backdrop-filter|blur\(/i.test(css), 'no blur in style.css');
assert(!/linear-gradient|radial-gradient/i.test(css), 'no decorative gradients in style.css');
assert(!/text-transform\s*:\s*uppercase/i.test(css), 'no all-capital labels in style.css');

function parseRoomVars(roomName: string): Record<string, string> {
  const pattern = new RegExp(`\\[data-room="${roomName}"\\]\\s*\\{([^}]*)\\}`);
  const match = css.match(pattern);
  assert(match, `src/style.css missing [data-room="${roomName}"] block`);
  const vars: Record<string, string> = {};
  for (const [, key, value] of match[1].matchAll(/(--[a-z-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    vars[key] = value.toLowerCase();
  }
  return vars;
}

for (const name of ROOM_NAMES) {
  const palette = ROOMS[name];
  const cssVars = parseRoomVars(name);
  assert.equal(cssVars['--room'], palette.room.toLowerCase(), `${name} --room matches ROOMS`);
  assert.equal(cssVars['--surface'], palette.surface.toLowerCase(), `${name} --surface matches ROOMS`);
  assert.equal(cssVars['--ink'], palette.ink.toLowerCase(), `${name} --ink matches ROOMS`);
  assert.equal(cssVars['--quiet-ink'], palette.quietInk.toLowerCase(), `${name} --quiet-ink matches ROOMS`);
  assert.equal(cssVars['--brass'], palette.brass.toLowerCase(), `${name} --brass matches ROOMS`);
  assert.equal(cssVars['--fault'], palette.fault.toLowerCase(), `${name} --fault matches ROOMS`);
  assert.equal(cssVars['--on-brass'], palette.onBrass.toLowerCase(), `${name} --on-brass matches ROOMS`);
  assert.equal(cssVars['--danger-surface'], palette.dangerSurface.toLowerCase(), `${name} --danger-surface matches ROOMS`);
  assert.equal(cssVars['--danger-ink'], palette.dangerInk.toLowerCase(), `${name} --danger-ink matches ROOMS`);

  const pairs: [string, string, string][] = [
    ['ink on room', cssVars['--ink'], cssVars['--room']],
    ['ink on surface', cssVars['--ink'], cssVars['--surface']],
    ['quiet-ink on room', cssVars['--quiet-ink'], cssVars['--room']],
    ['quiet-ink on surface', cssVars['--quiet-ink'], cssVars['--surface']],
    ['brass on room', cssVars['--brass'], cssVars['--room']],
    ['brass on surface', cssVars['--brass'], cssVars['--surface']],
    ['fault on room', cssVars['--fault'], cssVars['--room']],
    ['fault on surface', cssVars['--fault'], cssVars['--surface']],
    ['on-brass on brass', cssVars['--on-brass'], cssVars['--brass']],
    ['danger-ink on danger-surface', cssVars['--danger-ink'], cssVars['--danger-surface']],
  ];
  for (const [label, fg, bg] of pairs) {
    const ratio = contrastRatio(fg, bg);
    assert(ratio >= MIN_CONTRAST, `${name}: ${label} contrast ${ratio.toFixed(2)} < ${MIN_CONTRAST}`);
  }
}

assert(relativeLuminance(ROOMS.gallery.room) > 0.7, 'White gallery must be a true light page');
const nightLum = relativeLuminance(ROOMS.night.room);
for (const other of ROOM_NAMES.filter(room => room !== 'night')) {
  assert(nightLum < relativeLuminance(ROOMS[other].room), `night must be darker than ${other}`);
}

// Safety timeout: never looks clean, preserves known faults, never offers guide as primary action.
{
  const status = wireStatus({ faults: [makeFault(0), makeFault(1)], timedOut: true });
  assert.equal(status.state, 'unfinished');
  assert.equal(status.timedOut, true);
  assert.equal(status.lampLit, false);
  assert.equal(status.wireColor, 'fault');
  assert.equal(status.faultCount, 2);
  assert.equal(status.gaps.length, 2);
  assert.equal(status.showFixIt, true);
  assert.equal(status.primaryAction, 'fix');
  assert.equal(status.summary, 'Not finished (2 faults)');

  const noFaultTimedOut = wireStatus({ faults: [], timedOut: true });
  assert.equal(noFaultTimedOut.state, 'unfinished');
  assert.equal(noFaultTimedOut.lampLit, false);
  assert.equal(noFaultTimedOut.wireColor, 'fault');
  assert.equal(noFaultTimedOut.primaryAction, 'fix');
  assert.equal(noFaultTimedOut.summary, 'Not finished');
}

// Parts list ordering: opens with familiar parts (LED, button, knob, buzzer, sensor, display, motor, Pico), not 5 Adafruit boards.
{
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
  const catalog = buildCatalog(own, lib);
  const summary = classifyCatalog(catalog);
  const sorted = catalog.entries
    .filter(e => summary.byId[e.id].status === 'works')
    .map(entry => ({ entry, plainName: plainPartLabel(entry), wireable: true }))
    .sort(comparePartsForDisplay);
  const firstTenIds = sorted.slice(0, 10).map(item => item.entry.id);
  assert.equal(firstTenIds[0], 'kc-led-d5-0mm', 'Parts list must open with LED');
  assert.equal(firstTenIds[1], 'kc-sw-push-6mm', 'Second part must be push button');
  assert(firstTenIds.includes('mb-rotary-ec11e'), 'Opening list must include knob');
  assert(firstTenIds.includes('kc-12x9-5rm7-6'), 'Opening list must include buzzer');
  assert(firstTenIds.includes('af-938-oled-128x64'), 'Opening list must include display');
  assert(firstTenIds.includes('af-711-dc-toy-motor'), 'Opening list must include motor');
  assert(firstTenIds.includes('kc-pico-2-w'), 'Opening list must include Pico');
  assert(
    sorted.slice(0, 5).every(item => item.entry.kind !== 'board'),
    'First five parts must not be microcontroller boards',
  );
  assert.equal(oneSentenceReason('First sentence. Second sentence.'), 'First sentence.');
}

// Subfolder safety: no root-leading asset URLs in HTML pages or browser loaders.
for (const file of ['index.html', 'guide.html', 'draw.html', 'src/main.ts', 'src/parts-library.ts', 'src/hud/welcome.ts']) {
  const srcText = fs.readFileSync(file, 'utf8');
  assert(
    !/(['"`]|href=|src=)\/(ready|lib|parts|part-thumbs|gallery|fonts|specs|layouts|draw|guide\.html|index\.html|draw\.html|src\/)/.test(srcText),
    `${file} contains a root-leading asset path that breaks subfolder hosting`,
  );
}

// Brand rename: user-facing pages use Ohmigami (single constant), never the old "Wire Studio" name.
assert.equal(APP_NAME, 'Ohmigami');
for (const file of ['index.html', 'guide.html', 'draw.html', 'src/main.ts', 'src/guide/page.ts', 'src/guide/contents.ts', 'src/guide/design.ts']) {
  const srcText = fs.readFileSync(file, 'utf8');
  assert(!/Wire Studio/i.test(srcText), `${file} still shows old name "Wire Studio"`);
}

// Licences, GPL-3.0 and source link reachable on index, guide, and draw pages.
for (const file of ['index.html', 'guide.html', 'draw.html']) {
  const html = fs.readFileSync(file, 'utf8');
  assert(html.includes('./THIRD-PARTY-LICENSES.txt'), `${file} must link ./THIRD-PARTY-LICENSES.txt`);
  assert(html.includes('https://github.com/williavs/ohmigami'), `${file} must link https://github.com/williavs/ohmigami`);
  assert(html.includes('GPL-3.0'), `${file} must name GPL-3.0`);
  assert(!/nobody has built/i.test(html), `${file} must not show a draft line`);
}
for (const address of ['https://williavs.github.io/shellsmith/', 'https://williavs.github.io/tackjoint/', 'ohmigami/issues/new', 'buy.stripe.com', 'github.com/WillyV3', 'linkedin.com/in/willyv3']) {
  assert.equal(fs.readFileSync('index.html', 'utf8').split(address).length - 1, 2, `index.html must link ${address} on the welcome page and under Credits`);
}
assert(fs.existsSync('LICENSE'), 'LICENSE must exist');
assert(fs.readFileSync('LICENSE', 'utf8').includes('GNU GENERAL PUBLIC LICENSE'), 'LICENSE must be GPL-3.0');
assert.equal(JSON.parse(fs.readFileSync('package.json', 'utf8')).license, 'GPL-3.0-or-later');
assert(fs.existsSync('public/THIRD-PARTY-LICENSES.txt'), 'public/THIRD-PARTY-LICENSES.txt must exist');
assert(fs.existsSync('public/parts/LICENSE.md'), 'public/parts/LICENSE.md must exist');
{
  const libIndex = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8')) as Record<string, unknown>;
  const libLicense = fs.readFileSync('public/lib/LICENSE.md', 'utf8');
  for (const id of Object.keys(libIndex).filter(k => k.startsWith('af-'))) {
    assert(libLicense.includes(id), `public/lib/LICENSE.md missing Adafruit part ${id}`);
  }
}

// Every element src/main.ts looks up by id at start must exist in index.html, or the page does not start at all.
{
  const page = fs.readFileSync('index.html', 'utf8');
  const wanted = [...fs.readFileSync('src/main.ts', 'utf8').matchAll(/\$(?:<[\w]+>)?\('#([\w-]+)'\)/g)].map(m => m[1]);
  assert(wanted.length > 20, 'the id search in src/main.ts found too little');
  assert.deepEqual(wanted.filter(id => !page.includes(`id="${id}"`)), [], 'src/main.ts needs elements that index.html does not have');
}

// Gallery facts staleness, two-group structure, ordering, hero choice, Look sheet & Details spacing notes.
{
  const styleBySlug = Object.fromEntries(GALLERY_TILES.map(tile => [tile.slug, tile.style])) as Record<string, RouterStyle>;
  const freshFacts = computeGalleryFacts(styleBySlug);
  assert.deepEqual(
    GALLERY_FACTS,
    freshFacts,
    'src/hud/gallery-facts.json is stale — rerun: node tools/build-gallery-facts.ts',
  );

  for (const { slug, imageUrl } of GALLERY_TILES) {
    assert.equal(imageUrl, `gallery/${slug}.png`, `${slug}: the tile shows its own picture`);
    assert(fs.existsSync(`public/${imageUrl}`), `${slug}: picture file exists`);
  }
  const grouped = groupGalleryTiles(GALLERY_TILES);
  assert.deepEqual(
    grouped.map(section => section.heading),
    ['Build for your desk', 'Showpieces'],
    'Gallery groups must appear in exact order: Build for your desk, then Showpieces',
  );
  assert.equal(GALLERY_GROUPS.length, 2);

  // Every still circuit goes in Build for your desk ordered fewest parts first; every kinetic spec goes in Showpieces.
  const desk = grouped[0].items;
  const showpieces = grouped[1].items;
  assert(desk.length >= 10, 'Build for your desk must hold all still circuits');
  assert(showpieces.length >= 8, 'Showpieces must hold all kinetic circuits');
  for (let i = 1; i < desk.length; i++) {
    assert(
      (desk[i - 1].fact?.parts ?? 0) <= (desk[i].fact?.parts ?? 0),
      `Build for your desk must be ordered fewest parts first (${desk[i - 1].tile.slug} before ${desk[i].tile.slug})`,
    );
  }
  for (const item of desk) {
    const raw: Spec = JSON.parse(fs.readFileSync(`public/ready/${item.tile.slug}.json`, 'utf8'));
    assert(!raw.kinetic, `${item.tile.slug} has a kinetic block and belongs in Showpieces`);
    assert(item.fact, `${item.tile.slug} missing generated gallery fact`);
    const line = formatGalleryFacts(item.fact);
    assert.match(line, /^\d+ parts?, \d+ x \d+ cm, .+$/, `unexpected fact format: ${line}`);
    assert(!line.includes('·'), `fact line must not contain a middle dot: ${line}`);
  }
  for (const item of showpieces) {
    const raw: Spec = JSON.parse(fs.readFileSync(`public/ready/${item.tile.slug}.json`, 'utf8'));
    assert(Boolean(raw.kinetic), `${item.tile.slug} has no kinetic block and belongs in Build for your desk`);
    assert(item.fact, `${item.tile.slug} missing generated gallery fact`);
    const line = formatGalleryFacts(item.fact);
    assert.match(line, /^\d+ parts?, \d+ x \d+ cm, .+$/, `unexpected fact format: ${line}`);
    assert(!line.includes('·'), `fact line must not contain a middle dot: ${line}`);
  }

  // Welcome hero opens on a small desk piece, not the ferris wheel.
  assert.notEqual(WELCOME_HERO.slug, 'ferris-wheel-3d', 'WELCOME_HERO must not be ferris-wheel-3d');
  const heroFact = GALLERY_FACTS_BY_SLUG[WELCOME_HERO.slug];
  assert(heroFact && heroFact.group === 'desk', 'WELCOME_HERO must be a still desk piece');
  assert.equal(heroFact.parts, desk[0].fact!.parts, 'WELCOME_HERO must use the fewest-parts still desk circuit');

  // Welcome start actions: Make your own primary, More disclosure holding Open/Workbench/Draw, no welcome-moving button.
  const page = fs.readFileSync('index.html', 'utf8');
  assert(!page.includes('id="welcome-moving"'), 'welcome-moving button must be replaced by the Showpieces heading');
  const moreMatch = page.match(/<details id="welcome-more"[^>]*>([\s\S]*?)<\/details>/);
  assert(moreMatch, 'index.html must include <details id="welcome-more">');
  assert(moreMatch[1].includes('id="welcome-open"'), '#welcome-open must live inside #welcome-more');
  assert(moreMatch[1].includes('id="welcome-edit"'), '#welcome-edit must live inside #welcome-more');
  assert(moreMatch[1].includes('id="welcome-draw"'), '#welcome-draw must live inside #welcome-more');

  // Details sheet groups spacing notes under one closed disclosure, keeping faults and dangers untouched.
  assert(page.includes('<details id="spacing-notes"'), 'index.html must include #spacing-notes disclosure');
  assert(!/<details id="spacing-notes"[^>]*\bopen\b/.test(page), '#spacing-notes must be closed by default');
  assert(page.includes('id="spacing-list"'), 'index.html must include #spacing-list');

  // Look sheet shows Compact + Sculpture + More shapes without altering STYLE_OPTIONS.
  assert.equal(STYLE_OPTIONS.length, 6, 'engine STYLE_OPTIONS must stay unchanged');
  const lookSrc = fs.readFileSync('src/hud/look.ts', 'utf8');
  assert(lookSrc.includes("'Compact'") && lookSrc.includes("'Sculpture'") && lookSrc.includes("'More shapes'"));

  // No middle dots between facts in touched UI files.
  for (const file of ['index.html', 'src/make/more-view.ts', ...fs.readdirSync('src/hud').map(f => `src/hud/${f}`)]) {
    if (!fs.statSync(file).isFile()) continue;
    assert(!fs.readFileSync(file, 'utf8').includes('·'), `${file} must not contain a middle dot (·)`);
  }
}

console.log('hud: all passed');
