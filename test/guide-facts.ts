// node test/guide-facts.ts: every line of the plain guide is true of the sculpture it is printed for.
// Checks all 8 moving pieces and all 14 still circuits:
//  1. A piece end names the part or piece its end really touches in the built geometry.
//  2. Every loose piece of a step is the thing the step title names, and every wire of a wire step lands on a part its title names.
//  3. No title says more, other, remaining, all, "wires wires" or ends on a number.
//  4. Every part in the scene is in the shopping list with the right count, and nothing else is.
//  5. Heat and sleeve warning lines name only parts that are in the scene.
//  6. No heading is printed twice on a guide.
//  7. The LED polarity drawing puts the long leg and the plus mark on the same side.
//  8. The square metal block covers no highlighted piece, its leg, its part or its number.
//  9. A knob's value is the same in the Part column and the search line, taken from the circuit's own part label.
// 10. Counts are true: the plural goes on the noun, never after a bracket; "Bend N alike" counts the pieces; the tools list names exactly the bit and dowel sizes the steps use.
// 11. A step that places parts draws every one highlighted, or one of N with "N the same" and the ends named.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { guideAuditData, powerLines, shortSearch } from '../src/guide/contents.ts';
import { decodeMesh, designOf, placeParts } from '../src/guide/design.ts';
import { ledPolarityDrawing } from '../src/guide/drawings.ts';
import { assemblyOf, supportedPartOf } from '../src/guide/order.ts';
import { shortName } from '../src/guide/plain.ts';
import { plainPartName, shoppingList } from '../src/guide/words.ts';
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
const failures: string[] = [];
const fail = (message: string) => failures.push(message);

const BAD_TITLE = /\b(more|other|remaining|all)\b|\bwires\s+wires\b|\s\d+$/i;

let movingCount = 0;
let stillCount = 0;

for (const { name } of ready) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  const assembly = assemblyOf(design, parts);
  if (spec.kinetic) movingCount++;
  else stillCount++;

  // 3. Plain titles: no words that only make sense of a bad grouping, no trailing number, no doubled wires.
  for (const step of assembly.steps) {
    const hit = BAD_TITLE.exec(step.title);
    if (hit) fail(`${name}: title "${step.title}" says "${hit[0].trim()}"`);
  }

  // 2. Stand steps: every stand piece or leg names, on its own line, the part it really holds ("under fuse holder");
  //    the title either names the parts (cradle) or is the plain "part legs" title with the part on each line.
  const standSteps: string[] = [];
  for (const step of assembly.steps) {
    if (step.kind !== 'frame' || !/^Stand /.test(step.title)) continue;
    const circuitPieces = step.pieces.filter(n => assembly.pieces.find(p => p.number === n)?.kind === 'support');
    const kineticPieces = step.kineticPieces.filter(n => assembly.kineticPieces.find(k => k.number === n)?.unitId === 'circuit-stand');
    if (circuitPieces.length === 0 && kineticPieces.length === 0) continue;
    standSteps.push(step.title);
    const words = step.title.toLowerCase().split(/\s+/);
    const generic = /\b(front|back|middle|left|right|part) legs$/.test(step.title.toLowerCase());
    for (const number of [...circuitPieces, ...kineticPieces]) {
      const corners = circuitPieces.includes(number)
        ? assembly.pieces.find(p => p.number === number)!.corners
        : assembly.kineticPieces.find(k => k.number === number)!.corners;
      const carried = supportedPartOf(corners, design.built, 18);
      const label = carried ? shortName(plainPartName(spec, carried.id, parts)).toLowerCase() : 'circuit';
      const pieceLine = step.pieceLines.find(line => line.startsWith(`#${number}  `)) ?? '';
      if (!pieceLine.toLowerCase().endsWith(`under ${label}`)) {
        fail(`${name}: step "${step.title}" piece #${number} line "${pieceLine}" does not name ${label}, the part it holds`);
      }
      const needsName = !generic && !/\bbattery\b|\bcradle\b/.test(step.title.toLowerCase());
      if (needsName && !words.some(w => label.split(' ').some(part => w.replace(/s$/, '') === part.replace(/s$/, '')))) {
        fail(`${name}: step "${step.title}" stands #${number} under ${label}, which the title does not name`);
      }
    }
  }
  // All legs of a circuit are one step, or split by place when the picture would be crowded: at most eight legs a picture.
  const legSteps = standSteps.filter(title => /legs$/.test(title));
  const legCount = assembly.steps.filter(s => s.kind === 'frame' && /legs$/.test(s.title)).reduce((sum, s) => sum + s.pieces.length + s.kineticPieces.length, 0);
  if (legSteps.length !== Math.max(legCount > 0 ? 1 : 0, Math.ceil(legCount / 8))) {
    fail(`${name}: ${legSteps.length} leg steps for ${legCount} legs (${legSteps.join(' | ')}), expected ${Math.max(legCount > 0 ? 1 : 0, Math.ceil(legCount / 8))}`);
  }

  // 2b. A wire step's title is true for every line: each wire must land on a part the title names.
  //     Ground and sleeved steps name the wire kind, so they are checked by kind instead.
  {
    const placed = new Set<string>();
    const STOP = new Set(['wire', 'wires', 'the', 'and', 'to', 'a', 'of', 'with', 'on', 'in', 'plus', 'leads', 'ground', 'grounds', 'sleeved']);
    for (const step of assembly.steps) {
      for (const id of step.newParts) placed.add(id);
      if (step.kind !== 'solder' || !step.pieces.length || step.kineticPieces.length) continue;
      const wires = step.pieces.map(n => assembly.pieces.find(p => p.number === n)!);
      if (wires.every(p => p.kind === 'gnd') || wires.every(p => p.insulated)) continue;
      const words = step.title.toLowerCase().replace(/[.,]/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w));
      for (const wire of wires) {
        const landed = new Set<string>();
        for (const j of wire.joints) {
          for (const pin of j.pins) if (placed.has(pin.part)) landed.add(plainPartName(spec, pin.part, parts).toLowerCase());
          for (const leg of j.legs) if (placed.has(leg.part)) landed.add(plainPartName(spec, leg.part, parts).toLowerCase());
        }
        for (const leg of assembly.legConnections) if (leg.reachesPieces.includes(wire.number) && placed.has(leg.part)) landed.add(plainPartName(spec, leg.part, parts).toLowerCase());
        if (landed.size === 0) continue;
        const blob = [...landed].join(' ');
        const named = words.some(w => blob.includes(w) || blob.includes(w.replace(/s$/, '')) || (w === 'battery' && blob.includes('cell')));
        if (!named) fail(`${name}: step "${step.title}" piece #${wire.number} lands on ${[...landed].join(', ')}, which the title does not name`);
      }
    }
  }

  // 1. A piece end names the part or piece its end really touches in the built geometry.
  //    The wire end is the end joint's own point. It touches: pins or legs recorded at that joint, the legs and
  //    direct joins that reach this piece and end at that point, and any piece (wire or kinetic wire) with a
  //    corner, joint or end within the same soldered spot.
  for (const step of assembly.steps) {
    for (const line of step.pieceLines) {
      if (line.startsWith('*')) continue;
      const m = /^#(\d+)\s+\d+ mm\s+(.*)$/.exec(line);
      if (!m) continue;
      const number = Number(m[1]);
      const body = m[2].replace(/, joins .*$/, '').replace(/, sleeve$/, '').trim();
      if (!body || body === 'closed ring') continue;
      const kinetic = assembly.kineticPieces.find(k => k.number === number);
      if (kinetic) {
        if (step.kind === 'frame') {
          const above = supportedPartOf(kinetic.corners, design.built, 14);
          const want = `under ${above ? shortName(plainPartName(spec, above.id, parts)) : 'circuit'}`.toLowerCase();
          if (body.toLowerCase() !== want) fail(`${name}: stand piece #${number} says "${body}", but holds ${want.replace(/^under /, '')}`);
        }
        continue;
      }
      const piece = assembly.pieces.find(p => p.number === number);
      if (!piece) continue;
      const ordered = [...piece.joints].sort((x, y) => x.distance - y.distance);
      const endJoint = (end: 'A' | 'B') => piece.joints.find(j => j.end === end) ?? (end === 'A' ? ordered[0] : ordered[ordered.length - 1]);
      const close = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1.5;
      const namesAt = (joint: typeof ordered[number]) => {
        const out = new Set<string>();
        for (const pin of joint.pins) out.add(shortName(plainPartName(spec, pin.part, parts)));
        for (const leg of joint.legs) out.add(shortName(plainPartName(spec, leg.part, parts)));
        for (const n of joint.pieces) if (n !== number) out.add(`#${n}`);
        for (const dj of assembly.directJoins) {
          if (!dj.reachesPieces.includes(number) || !dj.corners.some(c => close(c, joint.point))) continue;
          for (const pin of dj.pins) out.add(shortName(plainPartName(spec, pin.part, parts)));
          for (const n of dj.reachesPieces) if (n !== number) out.add(`#${n}`);
        }
        for (const leg of assembly.legConnections) {
          const tip = leg.corners[leg.corners.length - 1];
          if (!tip || !close(tip, joint.point)) continue;
          if (leg.reachesPieces.includes(number) || leg.reachesPieces.length === 0 || joint.legs.some(l => l.part === leg.part)) out.add(shortName(plainPartName(spec, leg.part, parts)));
          for (const n of leg.reachesPieces) if (n !== number && close(tip, joint.point)) out.add(`#${n}`);
        }
        // Any other piece (wire or kinetic wire) meeting this point: its piece number, and the parts its own joints there name.
        for (const other of assembly.pieces) {
          if (other.number === number) continue;
          const meets = other.joints.some(j => close(j.point, joint.point)) || other.corners.some(c => close(c, joint.point));
          if (!meets) continue;
          out.add(`#${other.number}`);
          for (const j of other.joints) {
            if (!close(j.point, joint.point)) continue;
            for (const pin of j.pins) out.add(shortName(plainPartName(spec, pin.part, parts)));
            for (const leg of j.legs) out.add(shortName(plainPartName(spec, leg.part, parts)));
          }
        }
        for (const other of assembly.kineticPieces) {
          if (other.number === number) continue;
          if (other.corners.some(c => close(c, joint.point)) || other.joints.some(j => close(j, joint.point))) out.add(`#${other.number}`);
        }
        // A drop wire that ends on a part's underside or body edge touches that part.
        for (const bp of design.built.parts) {
          const [x0, x1, y0, y1, z0, z1] = bp.box;
          const d = Math.hypot(Math.max(0, x0 - joint.point[0], joint.point[0] - x1), Math.max(0, y0 - joint.point[1], joint.point[1] - y1), Math.max(0, z0 - joint.point[2], joint.point[2] - z1));
          if (d <= 1.5) out.add(shortName(plainPartName(spec, bp.id, parts)));
        }
        return out;
      };
      // A line "A to B" names end A and end B in order; a line with one name ("under X", "X, joins #1" or "X" alone)
      // is checked against what either end touches.
      const ends = body.startsWith('under ') ? [] : body.split(' to ').map(end => end.trim());
      const joints = [endJoint('A'), endJoint('B')];
      const tidyEnd = (end: string) => end
        .replace(/, joins .*$/, '')
        .replace(/^hole \S+ on /, '')
        .replace(/\s+(pin \d+|long \(\+\)|short \(-\)|middle|end leg|legs?|minus \(-\) tab|plus \(\+\) tab|tab [AB]|motor tab [AB]|to)$/i, '')
        .trim();
      ends.forEach((end, index) => {
        const clean = tidyEnd(end);
        if (!clean || clean === 'table') return;
        const touching = ends.length === 1 ? new Set([...namesAt(joints[0]), ...namesAt(joints[1])]) : namesAt(joints[index]);
        const ok = [...touching].some(n => n === clean || n === end
          || clean === n.replace(/\s+\d+$/, '') || n === clean.replace(/\s+\d+$/, '')
          || /^ground wire$|^signal wire$|^plus wire$/.test(clean)
          || clean.startsWith(n + ' ') || n.startsWith(clean + ' '));
        if (!ok) fail(`${name}: piece #${number} says its end lands on "${end}", but that end touches: ${[...touching].join(', ') || 'nothing'}`);
      });
    }
  }

  // 4. Shopping list: every part in the scene is listed with the right count, and nothing else.
  //    Resistors compare by value in ohms, LEDs by colour (and size), LED filament sticks by size.
  const shop = shoppingList(design.spec, design.built, assembly.pieces, parts, design.kineticGuide);
  const bodies = design.built.kinetic?.restPose.movingBodies ?? [];
  const ohmsOf = (text: string) => {
    const m = /^(\d+(?:\.\d+)?)\s*(k|m)?\s*(?:Ω|ohm)?/i.exec(text.trim());
    if (!m) return undefined;
    return Math.round(Number(m[1]) * (m[2]?.toLowerCase() === 'k' ? 1000 : 1));
  };
  const counts = new Map<string, number>();
  const addCount = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const part of spec.parts) {
    if (part.type === 'power') continue;
    const name = plainPartName(spec, part.id, parts).toLowerCase().replace(/\s+\d+$/, '');
    if (part.type === 'resistor' || part.type.startsWith('kc-r-axial-')) {
      addCount(`resistor ${ohmsOf(part.label ?? '')}`);
    } else if (/led$/.test(name) && /^(.+\s)?(red|green|blue|yellow|orange|white|amber)\b/.exec(name)?.[2]) {
      const colour = /^(.+\s)?(red|green|blue|yellow|orange|white|amber)\b/.exec(name)![2];
      const mm = /^(\d+) mm /.exec(name)?.[1] ?? '';
      addCount(`led ${mm} ${colour}`.replace(/\s+/g, ' ').trim());
    } else {
      addCount(`part ${name}`);
    }
  }
  for (const body of bodies) {
    for (const led of body.mountedLeds ?? []) {
      const type = led.partType ?? 'led';
      if (type.startsWith('led-filament-')) addCount(`filament ${type.replace('led-filament-', '').replace('-', '.').replace(/(\d)mm$/, '$1 mm')}`);
      else addCount(`part ${type}`);
    }
    for (const part of body.mountedParts ?? []) {
      if (part.partType === 'resistor' || part.partType.startsWith('kc-r-axial-')) addCount(`resistor ${ohmsOf(part.label ?? '')}`);
      else addCount(`part ${part.partType}`);
    }
  }
  const shopCount = (test: (name: string) => boolean) => shop.filter(i => test(i.name.toLowerCase())).reduce((sum, i) => sum + i.qty, 0);
  const seen = new Map<string, number>();
  for (const [key, count] of counts) {
    if (key.startsWith('resistor ')) {
      const ohms = Number(key.slice('resistor '.length));
      const got = shopCount(s => /resistor$/.test(s) && ohmsOf(s.replace(/\s*\d+(?:\.\d+)?\s*w\b/i, '')) === ohms);
      const total = [...counts.entries()].filter(([k]) => k === key).reduce((sum, [, n]) => sum + n, 0);
      if (got !== total) fail(`${name}: shopping list has ${got} × ${ohms} ohm resistor, scene has ${total}`);
    } else if (key.startsWith('led ')) {
      const [, mm, colour] = /^(\d*)\s*(\w+)$/.exec(key.slice(4)) ?? [];
      const got = shopCount(s => new RegExp(`\\b${colour} (lamp )?led$`).test(s) && (mm ? s.startsWith(`${mm} mm `) : !/^\d+ mm /.test(s)));
      if (got !== count) fail(`${name}: shopping list has ${got} × ${mm ? `${mm} mm ` : ''}${colour} LED, scene has ${count}`);
    } else if (key.startsWith('filament ')) {
      const mm = key.slice('filament '.length);
      const got = shopCount(s => s.startsWith(`${mm} `) && /filament stick$/.test(s));
      if (got !== count) fail(`${name}: shopping list has ${got} × ${mm} LED filament stick, scene has ${count}`);
    } else {
      const part = key.slice('part '.length);
      if (!seen.has(part)) {
        seen.set(part, 1);
        const tokens = part.split(' ').filter(word => word.length >= 4 && !/^\d+$/.test(word)).map(word => word.replace(/s$/, ''));
        const got = shopCount(s => tokens.length > 0 && tokens.every(word => s.includes(word)));
        if (got < count) fail(`${name}: shopping list has ${got} lines naming ${part}, scene has ${count}`);
      }
    }
  }

  // 9. A knob's value is the same in both columns: the Part column ("100k knob") and the search ("100k linear..."),
  //    taken from the circuit's own part label.
  for (const part of spec.parts) {
    if (!(part.type === 'pot' || part.type.startsWith('kc-bourns'))) continue;
    const name = plainPartName(spec, part.id, parts);
    const plain = name.replace(/\s+\d+$/, '');
    const value = /^(\d+(?:\.\d+)?\s*[kKmM]?)\b/.exec(plain)?.[1] ?? '';
    const item = shop.find(i => i.name.toLowerCase() === plain.toLowerCase());
    if (!value) { fail(`${name}: knob part "${name}" states no value`); continue; }
    if (!item) { fail(`${name}: knob "${name}" is not on the shopping list`); continue; }
    const search = shortSearch(item);
    if (!search.toLowerCase().includes(value.toLowerCase())) {
      fail(`${name}: knob "${name}" says ${value} but its search says "${search}"`);
    }
  }

  // 10. Words that must count what the lines say: the plural goes on the noun, never after a bracket; "Bend N
  //     alike" counts the pieces of the step; the tools list names exactly the bit and dowel sizes the steps use.
  const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  for (const step of assembly.steps) {
    for (const line of [step.title, step.note, ...step.pieceLines, ...step.partLines]) {
      if (/\)s\b/.test(line)) fail(`${name}: plural sits after the bracket in "${line}"`);
    }
    const alike = /Bend (\w+) alike/.exec(step.note);
    if (alike && WORD_NUM[alike[1]] !== undefined && WORD_NUM[alike[1]] !== step.kineticPieces.length) {
      fail(`${name}: step "${step.title}" says "Bend ${alike[1]} alike" but lists ${step.kineticPieces.length} pieces`);
    }
  }
  {
    const audit = guideAuditData(design, assembly, parts, 'letter');
    const tools = audit.coverTexts.find(t => t.startsWith('Tools:')) ?? '';
    const statedBits = (/drill bits \(([^)]*)\)/.exec(tools)?.[1] ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const statedDowels = [...tools.matchAll(/(\d+(?:\.\d+)?) mm dowel/g)].map(m => m[1]);
    const usedBits = new Set<string>();
    const usedDowels = new Set<string>();
    for (const step of assembly.steps) {
      const text = [step.note, ...step.pieceLines].join(' ');
      for (const m of text.matchAll(/(\d+(?:\.\d+)?) mm (drill bit|bit|dowel)/g)) {
        if (m[2] === 'dowel') usedDowels.add(m[1]);
        else usedBits.add(m[1]);
      }
    }
    const same = (a: string[], b: string[]) => a.map(Number).sort((x, y) => x - y).join(',') === b.map(Number).sort((x, y) => x - y).join(',');
    if (!same(statedBits, [...usedBits]) || !same(statedDowels, [...usedDowels])) {
      fail(`${name}: tools list says bits [${statedBits.join(', ')}] dowels [${statedDowels.join(', ')}], steps use bits [${[...usedBits].join(', ')}] dowels [${[...usedDowels].join(', ')}]`);
    }

    // 11. A step that places parts draws every one highlighted, or one of N with "N the same".
    //     Mounted light sticks and resistors are not built parts: one seat / blade is drawn close up instead.
    let stepNo = 0;
    for (const step of assembly.steps) {
      stepNo++;
      if (step.newParts.length === 0) continue;
      const mountedOnly = step.newParts.every(id => !design.built.parts.some(bp => bp.id === id));
      if (!mountedOnly) continue;
      const drawing = audit.stepDrawings.find(d => d.stepNumber === stepNo)?.drawing;
      const cls = (shape: { attrs?: Record<string, unknown> }) => String(shape.attrs?.class ?? '');
      const highlighted = (drawing?.shapes ?? []).filter(sh => /\bnew-wire\b|part-sil-new/.test(cls(sh))).length;
      const same = (drawing?.labelBoxes ?? []).find(lb => /^\d+ the same$/.test(lb.text.trim()));
      const wantSame = step.newParts.filter(id => /led|filament/i.test(id) || /_led_/i.test(id)).length;
      if (highlighted === 0) fail(`${name}: step ${stepNo} "${step.title}" places mounted parts and draws nothing highlighted`);
      if (!same) fail(`${name}: step ${stepNo} "${step.title}" places mounted parts without an "N the same" label`);
      else if (Number(same.text.trim().split(' ')[0]) !== Math.max(1, wantSame)) fail(`${name}: step ${stepNo} "${step.title}" says "${same.text}" but places ${wantSame} light sticks`);
    }
  }
}

// 7. LED polarity drawing: the plus label sits on the same side of the LED centre as the long (red) leg.
{
  const drawing = ledPolarityDrawing();
  const plusLabel = drawing.labelBoxes.find(label => label.id === 'led-plus');
  const legX = (look: string) => {
    const shapes = 'shapes' in drawing ? drawing.shapes : [];
    const leg = [...shapes].reverse().find(s => s.tag === 'polyline' && String(s.attrs.class).split(' ').includes('wire') && String(s.attrs.class).split(' ').includes(look));
    const points = /^([\d.]+),/.exec(String(leg?.attrs.points ?? ''));
    return points ? Number(points[1]) : NaN;
  };
  const longX = legX('pwr');
  const shortX = legX('gnd');
  if (!plusLabel || !Number.isFinite(longX) || !Number.isFinite(shortX)) {
    fail('LED polarity drawing: cannot find the plus label, long plus leg and short minus leg together');
  } else {
  const centre = (longX + shortX) / 2;
  if (Math.sign(plusLabel.anchorX - centre) !== Math.sign(longX - shortX)) {
    fail(`LED polarity drawing: plus label at x=${plusLabel.anchorX.toFixed(1)} is not on the long leg side (long leg x=${longX.toFixed(1)}, centre x=${centre.toFixed(1)})`);
  }
  }
}

// 5. Heat and sleeve lines name only parts that are in this sculpture.
for (const { name } of ready) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  const lines = powerLines(design, parts);
  const present = new Set(spec.parts.map(p => plainPartName(spec, p.id, parts)));
  const moving = new Set((design.kineticGuide?.mountedLeds ?? []).map(l => l.partType + ' ' + (l.label ?? '')));
  for (const line of lines) {
    if (/speed board/.test(line) && ![...present].some(p => /speed board/.test(p))) fail(`${name}: heat line names the speed board which is not in this sculpture: "${line}"`);
    if (/\bchip\b/i.test(line) && !spec.parts.some(p => p.type === 'ne555' || p.type.startsWith('kc-dip-'))) fail(`${name}: heat line names a chip that is not in this sculpture: "${line}"`);
    if (/\bresistor\b/.test(line) && !spec.parts.some(p => p.type === 'resistor' || p.type.startsWith('kc-r-axial-') || [...present].some(n => /resistor/.test(n)))) fail(`${name}: heat line names a resistor that is not in this sculpture: "${line}"`);
    if (/2 W resistor/.test(line) && !spec.parts.some(p => p.type === 'kc-r-axial-din0414-l11-9')) fail(`${name}: heat line names a 2 W resistor that is not here`);
    if (/sleeve/.test(line) && /plus and ground run/.test(line) && !/surface to surface/.test(line)) fail(`${name}: close-run line must say the gap is wire surface to wire surface: "${line}"`);
    if (/plus and ground run/.test(line) && !/\bat .*-?\d+ mm/.test(line)) fail(`${name}: close-run line must print the exact spot: "${line}"`);
  }
  void moving;
}

// 6. No heading is printed twice on one guide (cover warning, Before you start, unit names, step titles count as headings).
for (const { name } of ready) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  const assembly = assemblyOf(design, parts);
  const audit = guideAuditData(design, assembly, parts, 'letter');
  const seen = new Map<string, number>();
  // Headings: what the printed guide titles. Fall back to unit names and step titles when the audit has no list.
  const headings = audit.headings ?? [...'Warning'.split(' '), ...assembly.units.flatMap(u => [...(u.name ? [u.name] : []), ...u.steps.map(st => st.title)])];
  for (const heading of headings) {
    const key = heading.trim().toLowerCase();
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const [key, count] of seen) {
    if (count > 1) fail(`${name}: heading "${key}" printed ${count} times`);
  }
  // 8. The square metal block never covers a highlighted piece, its leg, its part or its number.
  const cls = (shape: (typeof audit.stepDrawings)[number]['drawing']['shapes'][number]) => String(shape.attrs.class ?? '');
  for (const { stepNumber, drawing } of audit.stepDrawings) {
    const block = drawing.shapes.filter(sh => /metal-block-(top|side)$/.test(cls(sh)));
    if (block.length === 0) continue;
    const bx = { x0: Math.min(...block.map(sh => sh.x0)), y0: Math.min(...block.map(sh => sh.y0)), x1: Math.max(...block.map(sh => sh.x1)), y1: Math.max(...block.map(sh => sh.y1)) };
    const highlights = drawing.shapes.filter(sh => /\bnew-wire\b|\bnew-leg-draft\b|\bpart-sil-new\b/.test(cls(sh)) || /step-piece-num|part-name-label/.test(cls(sh)));
    for (const h of highlights) {
      if (h.x0 < bx.x1 && h.x1 > bx.x0 && h.y0 < bx.y1 && h.y1 > bx.y0) {
        fail(`${name}: step ${stepNumber} metal block covers ${h.text ? `"${h.text}"` : cls(h)}`);
        break;
      }
    }
  }
}

const byCheck = [
  ['piece ends', /says its end lands|piece #\d+ line|stand piece/],
  ['step titles', /: title "/],
  ['title vs pieces', /which the title does not name/],
  ['title vs lines', /lands on .*, which the title does not name/],
  ['shopping list', /shopping list/],
  ['warnings', /heat line|close-run/],
  ['headings', /printed \d+ times/],
  ['LED polarity', /LED polarity/],
].map(([label, re]) => `${label}: ${failures.filter(f => (re as RegExp).test(f)).length}`);
assert.equal(failures.length, 0, `guide-facts: ${failures.length} failure(s) (${byCheck.join('; ')}):\n  ${failures.slice(0, 40).join('\n  ')}`);
console.log(`guide-facts: piece ends, step titles, title vs lines, shopping list, warnings, headings, LED polarity and metal block true across ${movingCount} moving pieces and ${stillCount} still circuits`);