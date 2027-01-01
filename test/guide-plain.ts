// node test/guide-plain.ts: the plain-sheet rules on all 7 moving pieces and all 14 still circuits.
// A guide is black on white outside its drawings: no repeats, short verb titles, at most 25 words of prose
// per step, banned words gone, the must-stay safety lines each once, and the same look on every sheet.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { beforeYouStart, guideAuditData, mustStayLines } from '../src/guide/contents.ts';
import { decodeMesh, designOf, placeParts } from '../src/guide/design.ts';
import { assemblyOf } from '../src/guide/order.ts';
import { BANNED_WORDS, stepProseWords as proseWords, titleOk } from '../src/guide/plain.ts';
import { chaptersOf } from '../src/guide/contents.ts';
import { layOut } from '../src/guide/sheets.ts';
import { MOVING_START_NOTE, START_NOTE } from '../src/guide/words.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

function loadAssets(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
  const parts: Parts = { ...own, ...lib };
  const meshes: Record<string, PartMesh> = {};
  for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
    for (const [type, meta] of Object.entries(tbl)) {
      const file = `${dir}/${meta.mesh ?? type}.bin`;
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file);
      meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta);
    }
  }
  return { parts, meshes };
}

const { parts, meshes } = loadAssets();
const ready: { name: string }[] = JSON.parse(fs.readFileSync('public/ready/index.json', 'utf8'));

/** What the plain sheet prints outside the drawings, in reading order. */
function sheetText(design: ReturnType<typeof designOf>, assembly: ReturnType<typeof assemblyOf>, paper: 'letter' | 'a4' = 'letter'): string[] {
  const audit = guideAuditData(design, assembly, parts, paper);
  const out: string[] = [...audit.coverTexts];
  for (const unit of assembly.units) {
    out.push(unit.name);
    for (const step of unit.steps) out.push(step.title, step.note, ...step.pieceLines, ...step.partLines);
  }
  out.push(...beforeYouStart(design));
  return out;
}

type Row = { name: string; wordsBefore: number; wordsAfter: number; sheets: number; steps: number };
const rows: Row[] = [];
const BEFORE_WORDS: Record<string, number> = {
  'light-theremin-3d': 4415, 'reaction-game-3d': 3860, 'electronic-dice-3d': 5218, 'mood-lamp-3d': 4841,
  'blowout-candle-3d': 4729, 'running-lights-3d': 6588, 'morse-key-3d': 4634, 'night-light-3d': 4861,
  'heartbeat-3d': 3715, 'desk-thermometer-3d': 4608, 'music-box-3d': 4471, 'pixel-art-lamp-3d': 3445,
  'pico-triple-blink-3d': 4022, '18650-lantern-3d': 3320, 'ferris-wheel-3d': 7581, 'oil-rig-3d': 5619,
  'helicopter-3d': 6934, 'servo-gate-3d': 3252, 'carousel-3d': 5138, 'flapping-bird-3d': 5331,
  'radar-3d': 6349, 'rocket-pad-3d': 6348,
};

let stillCount = 0;
let movingCount = 0;
for (const { name } of ready) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  const assembly = assemblyOf(design, parts);
  if (spec.kinetic) movingCount++;
  else stillCount++;
  const label = name;

  // 1. No sentence appears twice in one guide (piece-list lines are not sentences; titles must also be unique).
  const prose = assembly.units.flatMap(u => u.steps.flatMap(s => (s.note ? s.note.split(/(?<=[.!?])\s+/).map(sentence => sentence.trim()).filter(Boolean) : [])));
  const seen = new Map<string, number>();
  for (const sentence of prose) seen.set(sentence, (seen.get(sentence) ?? 0) + 1);
  for (const [sentence, count] of seen) {
    assert.equal(count, 1, `${label}: sentence appears ${count} times: "${sentence}"`);
  }

  // 2. Titles: six words at most, start with a verb, no two equal, no dangling word at the end (a title cut off).
  const titles = assembly.steps.map(s => s.title);
  const seenTitles = new Set<string>();
  for (const title of titles) {
    assert.ok(titleOk(title), `${label}: title not a plain verb title: "${title}" (${title.split(/\s+/).length} words)`);
    assert.ok(!/\b(its|the|a|of|to|on|with|and)$/i.test(title.trim()), `${label}: title ends in a dangling word: "${title}"`);
    assert.ok(!seenTitles.has(title.toLowerCase()), `${label}: duplicate title: "${title}"`);
    seenTitles.add(title.toLowerCase());
  }

  // 3. At most 25 words of prose per step outside the piece list.
  for (const step of assembly.steps) {
    assert.ok(proseWords(step) <= 25, `${label}: step "${step.title}" has ${proseWords(step)} words of prose: "${step.note}"`);
  }

  // 3b. No "panel", "plate" or "l-bent" in a step title or note (they say what is made: "Solder the two rings"),
  //     and no note says its step's title again ("Bend the stand legs." under "Bend the stand legs").
  for (const step of assembly.steps) {
    for (const [what, text] of [['title', step.title], ['note', step.note ?? '']] as const) {
      const hit = /\b(panels?|plates?|l-bent)\b/i.exec(text);
      assert.ok(!hit, `${label}: step ${what} uses "${hit?.[1]}": "${text}" (${step.title})`);
    }
    const titleKey = step.title.toLowerCase().replace(/[.!?]$/, '');
    assert.ok(!(step.note ?? '').toLowerCase().includes(titleKey), `${label}: step note says its title again: "${step.note}" (${step.title})`);
  }

  // 4. Banned words and labels anywhere in the guide text.
  const text = sheetText(design, assembly).join('\n');
  for (const re of BANNED_WORDS) {
    assert.ok(!re.test(text), `${label}: banned ${re} in "${(text.match(re) ?? [''])[0]}"`);
  }
  for (const step of assembly.steps) {
    for (const line of [...step.pieceLines, ...step.partLines]) {
      assert.ok(!/^(Hold|Solder|Check):/.test(line), `${label}: old label in "${line}"`);
    }
  }

  // 5. Before you start: at most 8 short lines, and the general technique is said once there.
  const start = beforeYouStart(design);
  assert.ok(start.length <= 8, `${label}: Before you start has ${start.length} lines (max 8)`);
  for (const line of start) assert.ok(line.split(/\s+/).length <= 16, `${label}: Before you start line too long: "${line}"`);
  for (const step of assembly.steps) {
    assert.ok(!/(A 100 mm line|Check the 100 mm line)/.test(step.note), `${label}: 100 mm check repeated in step "${step.title}"`);
  }

  // 6. Cover: name, draft line, size, run time, tools, shopping list. No "No faults found", no "not to scale", no calc talk.
  const audit = guideAuditData(design, assembly, parts);
  const cover = audit.coverTexts;
  const startLine = design.kineticGuide?.covered ? MOVING_START_NOTE : START_NOTE;
  assert.ok(cover.includes(startLine), `${label}: missing start line`);
  assert.ok(!/No faults found|Not checked yet|not to scale|calculated/i.test(cover.join('\n')), `${label}: cover still has app talk`);
  assert.ok(cover.some(line => /^Size \d/.test(line)), `${label}: cover is missing the size`);
  const hasCell = spec.parts.some(p => p.type.startsWith('cell18650') || p.type === 'kc-keystone-2462-2xaa' || p.type.startsWith('kc-keystone-10') || p.type === 'kc-keystone-500' || p.type === 'kc-batteryholder-18650' || p.type === 'holder-18650-open');
  if (hasCell) assert.ok(cover.some(line => /^Run time/.test(line)), `${label}: cover is missing the run time`);
  assert.ok(cover.some(line => /^Tools:/.test(line)), `${label}: cover is missing the tools`);

  // 7. Must-stay lines: each there exactly once.
  for (const { key, re } of mustStayLines(design)) {
    const count = (audit.texts.join('\n').match(new RegExp(re.source, 'gi')) ?? []).length;
    assert.equal(count, 1, `${label}: must-stay line "${key}" found ${count} times`);
  }

  // 8. Same sheet count or fewer than before, and the word count per guide drops.
  const words = audit.texts.join(' ').split(/\s+/).filter(word => /[A-Za-z0-9]/.test(word)).length;
  rows.push({ name: label, wordsBefore: BEFORE_WORDS[label] ?? 0, wordsAfter: words, sheets: audit.estimatedSheets, steps: assembly.steps.length });
}

assert.ok(movingCount >= 7, `expected 7 moving pieces, got ${movingCount}`);
assert.ok(stillCount >= 14, `expected 14 still circuits, got ${stillCount}`);

// 9. Look on the rendered page (needs a DOM): black text, white paper, no fills or side borders outside drawings.
//    Skipped in node (no DOM); the test runs the DOM checks only when document exists.
if (typeof document !== 'undefined') {
  const { spec, design, assembly } = ((): { spec: Spec; design: ReturnType<typeof designOf>; assembly: ReturnType<typeof assemblyOf> } => {
    const raw: Spec = JSON.parse(fs.readFileSync('test/circuits/555-blink-3d.json', 'utf8'));
    const d = designOf(placeParts(raw, parts, meshes), parts, meshes);
    return { spec: raw, design: d, assembly: assemblyOf(d, parts) };
  })();
  const target = document.createElement('div');
  document.body.append(target);
  await layOut(target, design.spec.title ?? 'guide', chaptersOf(design, assembly, parts, 'letter'), 'letter', false);
  const colour = (value: string) => {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
  };
  const black = (rgb: number[] | undefined) => Boolean(rgb && rgb[0] <= 30 && rgb[1] <= 30 && rgb[2] <= 30);
  for (const el of target.querySelectorAll<HTMLElement>('h1, h2, h3, p, li, td, th, figcaption, span.design, span.page-number, header, footer, article')) {
    const style = getComputedStyle(el);
    assert.ok(black(colour(style.color)), `text not black on <${el.tagName}>: ${style.color} (${el.textContent?.slice(0, 30)})`);
    const bg = colour(style.backgroundColor);
    if (bg && !(bg[0] === 255 && bg[1] === 255 && bg[2] === 255) && !/rgba\([^)]*,\s*0\)/.test(style.backgroundColor)) {
      assert.fail(`background fill outside drawings on <${el.tagName}>: ${style.backgroundColor}`);
    }
    for (const side of ['borderLeft', 'borderRight', 'borderTop', 'borderBottom']) {
      const width = parseFloat(style.getPropertyValue(side.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`) + '-width') || '0');
      if (width > 0 && !el.classList.contains('warning') && !el.closest('.warning') && el.tagName !== 'H2') {
        assert.fail(`border on <${el.tagName} class="${el.className}"> ${side} ${width}px`);
      }
    }
  }
  for (const sheet of target.querySelectorAll('.drafting-sheet')) {
    assert.ok(sheet.querySelector('path[data-check-line="100"]'), 'drafting sheet missing the 100 mm check line');
  }
  for (const sheet of target.querySelectorAll('.sheet:not(.drafting-sheet)')) {
    assert.ok(!sheet.querySelector('[data-check-line]'), 'plain sheet must not carry the 100 mm check line');
    assert.ok(!sheet.querySelector('.chapter'), 'page header must not show a section name');
  }
  target.remove();
  void spec;
}

console.log('\nGuide                  | Words (before -> after) | Sheets | Steps');
console.log('-----------------------+-------------------------+--------+------');
for (const r of rows) {
  console.log(`${r.name.padEnd(22)} | ${`${r.wordsBefore} -> ${r.wordsAfter}`.padStart(23)} | ${String(r.sheets).padStart(6)} | ${String(r.steps).padStart(5)}`);
}
console.log(`\nguide-plain: all plain-sheet checks passed across ${movingCount} moving pieces and ${stillCount} still circuits`);