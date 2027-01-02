// nice -n 10 node test/complete.ts
// Enforces Rule 1 on EVERY ready circuit in public/ready/index.json and on 200 seeded generated circuits
// from "Make your own" (both Examples / generate() and Pick parts / planCircuit()):
//   (a) power source (or USB-powered board with "Powered through the Pico's USB plug" in Details),
//   (b) on/off switch in the plus line (for external supplies),
//   (c) something it visibly or audibly does,
//   (d) every part with a job,
//   (e) power budget within the source,
//   (f) zero faults.
// Also verifies 18650 (holder + bare cell with honest fire danger + tab-soldering guide + add protection),
// coin cell (<= 20 mA), 2 x AA holder, CMOS TLC555 on 3.7 V / 3 V, and live Details power switching.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkCompleteness, selfPoweredBoardNote } from '../src/checks/complete.ts';
import { dangers, powerWarnings } from '../src/checks/danger.ts';
import { computePowerBudget } from '../src/checks/power-budget.ts';
import { GALLERY_TILES } from '../src/hud/welcome.ts';
import { build } from '../src/engine/index.ts';
import {
  STILL_CIRCUIT_RECIPES,
  detectCurrentPowerChoice,
  generate,
  swapCircuitSupply,
  type LedColour,
  type SpeedPreset,
  type SupplyId,
  type Wish,
} from '../src/generate/index.ts';
import { guideAuditData } from '../src/guide/contents.ts';
import { designOf, placeParts } from '../src/guide/design.ts';
import { assemblyOf } from '../src/guide/order.ts';
import { safePowerInstructions, shoppingList } from '../src/guide/words.ts';
import { layoutBatch } from '../src/make/layout.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';
import { planCircuit, type PickItem } from '../src/wiring/index.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const ownParts: Parts = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/parts/index.json'), 'utf8'));
const libParts: Parts = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/lib/index.json'), 'utf8'));
const catalog = buildCatalog(ownParts, libParts);
const parts: Parts = catalog.metas;

const meshes: Record<string, PartMesh> = {};
function ensureMeshes(spec: Spec) {
  for (const p of spec.parts) {
    if (meshes[p.type]) continue;
    const entry = catalog.byId[p.type];
    if (!entry) continue;
    const raw = fs.readFileSync(path.join(ROOT, 'public', entry.source, entry.meshFile));
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    meshes[p.type] = decodePartMesh(ab, entry.meta);
  }
}

const t0 = performance.now();

// 1. Every ready circuit in public/ready/index.json must satisfy Rule 1 (a)-(f) + 0 dangers.
const readyIndex: { name: string; label?: string; faults: number; dangers: number }[] = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'public/ready/index.json'), 'utf8'),
);
assert.ok(readyIndex.length >= 15, `expected >= 15 ready circuits, got ${readyIndex.length}`);

let stillCount = 0;
let movingCount = 0;

for (const entry of readyIndex) {
  const spec: Spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/ready', `${entry.name}.json`), 'utf8'));
  ensureMeshes(spec);
  const built = build(spec, parts, { meshes, mode: 'full', arrange: false });
  const comp = checkCompleteness(spec, built, parts);
  assert.equal(comp.ok, true, `ready/${entry.name} failed Rule 1:\n  ${comp.failures.join('\n  ')}`);
  const dList = dangers(spec, built);
  assert.deepEqual(dList, [], `ready/${entry.name} has dangers: ${dList.join('; ')}`);

  if (spec.kinetic) {
    movingCount++;
    continue;
  }

  stillCount++;
  assert.ok(entry.label && entry.label.length >= 5 && entry.label.length <= 20, `still ready/${entry.name} label "${entry.label}" must be 5..20 chars`);
  assert.ok(spec.description && spec.description.length >= 20, `still ready/${entry.name} missing one-sentence description`);
  const tile = GALLERY_TILES.find(t => t.slug === entry.name);
  assert.ok(tile && tile.whatItDoes && tile.whatItDoes.length >= 20, `still ready/${entry.name} missing Welcome card with whatItDoes`);
  assert.equal(spec.parts.some(p => p.type === 'kc-batteryholder-18650'), false, `still ready/${entry.name} must not use the old black 18650 holder`);
  const budget = computePowerBudget(spec, built);
  const pw = powerWarnings(spec, built);
  assert.deepEqual(pw, [], `still ready/${entry.name} has powerWarnings: ${pw.join('; ')}`);

  // Verify guide builds cleanly and shopping list + power wording match how the piece is powered.
  const placed = placeParts(spec, parts, meshes);
  const design = designOf(placed, parts, meshes, built);
  assert.equal(design.problems.length, 0, `still ready/${entry.name} guide problems: ${design.problems.join(' | ')}`);
  const assembly = assemblyOf(design, parts);
  const shopText = shoppingList(placed, built, assembly.pieces, parts)
    .map(i => `${i.name} ${i.detail}`)
    .join('\n')
    .toLowerCase();
  if (comp.selfPoweredNote) {
    assert.match(shopText, /usb cable/, `ready/${entry.name}: USB-powered board shopping list must include a USB cable`);
    const guideText = [
      ...guideAuditData(design, assembly, parts, 'letter').texts,
      ...safePowerInstructions(placed, built),
    ].join('\n');
    assert.match(guideText, /plug a usb cable into the /i, `ready/${entry.name}: guide must say to plug a USB cable into the board`);
    assert.doesNotMatch(guideText, /18650|fuse|bench/i, `ready/${entry.name}: USB-powered board guide must not mention 18650, fuse, or bench supply`);
  } else {
    assert.ok(spec.parts.some(p => p.type === 'cell18650-tabs'), `still ready/${entry.name} must default to the new tabbed 18650 cell model`);
    assert.ok(comp.hasPowerSwitch, `still ready/${entry.name}: must have an on/off slide switch in the plus line`);
    assert.ok(budget.estimatedRuntimeHours !== null && budget.estimatedRuntimeHours > 0, `still ready/${entry.name} missing 18650 run-time estimate`);
    assert.match(shopText, /slide switch/, `ready/${entry.name}: shopping list must include the slide switch`);
    assert.match(shopText, /18650/, `ready/${entry.name}: shopping list must include the 18650 cell/holder`);
  }
}

assert.ok(stillCount >= STILL_CIRCUIT_RECIPES.length, `expected at least ${STILL_CIRCUIT_RECIPES.length} still circuits in menu, got ${stillCount}`);
for (const recipe of STILL_CIRCUIT_RECIPES) {
  assert.ok(readyIndex.some(e => e.name === recipe.slug), `still recipe ${recipe.slug} missing from public/ready/index.json`);
}
console.log(`ready circuits: ${stillCount} still + ${movingCount} moving all passed Rule 1 (0 faults, 0 dangers)`);

// 2. Power choices & voltage/safety checks: bare 18650, protected 18650, coin cell, 2xAA, CMOS 555, live swap.
{
  // (a) Bare 18650 on 555 blinker: uses CMOS TLC555, keeps honest fire danger line, guide explains safe tab soldering + sleeve.
  const bare555 = generate(
    { supply: '18650-bare', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red', speed: 'medium' }] },
    parts,
  );
  assert.equal(bare555.ok, true, bare555.ok ? '' : bare555.error);
  if (bare555.ok) {
    ensureMeshes(bare555.spec);
    assert.match(bare555.spec.parts.find(p => p.type === 'ne555')?.label ?? '', /TLC555/i, '3.7 V 555 must name CMOS TLC555');
    const laid = layoutBatch(bare555.spec, parts, meshes, { baseSeed: 1, count: 3, budgetMs: 900, earlyStop: true });
    const cand = laid.best;
    const comp = checkCompleteness(cand.spec, cand.built, parts);
    assert.equal(comp.ok, true, `bare 18650 555 must satisfy Rule 1: ${comp.failures.join('; ')}`);
    const dList = dangers(cand.spec, cand.built);
    assert.ok(dList.some(d => /wired bare/i.test(d) && /catch fire/i.test(d)), 'bare 18650 must keep its fire danger line');
    const guideLines = safePowerInstructions(cand.spec, cand.built).join('\n');
    assert.match(guideLines, /tabbed cell/i, 'guide must explain tabbed 18650 cells');
    assert.match(guideLines, /no heat on the metal can/i, 'guide must warn no heat on the can');
    assert.match(guideLines, /sleeve/i, 'guide must instruct sleeving the plus lead');

    // "Add a protection board" live swap converts bare 18650 -> protected 18650 with 0 dangers!
    const protSwap = swapCircuitSupply(cand.spec, '18650-protected-5v', parts);
    assert.equal(protSwap.ok, true, protSwap.ok ? '' : protSwap.error);
    if (protSwap.ok) {
      ensureMeshes(protSwap.spec);
      assert.equal(detectCurrentPowerChoice(protSwap.spec), '18650-protected-5v');
      const protLaid = layoutBatch(protSwap.spec, parts, meshes, { baseSeed: 1, count: 3, budgetMs: 1100, earlyStop: true });
      assert.equal(dangers(protLaid.best.spec, protLaid.best.built).length, 0, 'added protection board must clear dangers');
      assert.equal(checkCompleteness(protLaid.best.spec, protLaid.best.built, parts).ok, true);
    }
  }

  // (b) Coin cell accepts low-draw LED / TLC555 and refuses high-draw Pico.
  const coinOk = generate({ supply: 'coin-3v', blocks: [{ block: 'led', ledCount: 2, ledColour: 'red' }] }, parts);
  assert.equal(coinOk.ok, true, coinOk.ok ? '' : coinOk.error);
  const coinPico = generate({ supply: 'coin-3v', blocks: [{ block: 'pico-leds', ledCount: 1, ledColour: 'red' }] }, parts);
  assert.equal(coinPico.ok, false, 'coin cell must refuse Pico (> 20 mA)');
  if (!coinPico.ok) assert.match(coinPico.error, /20 mA/);

  // (c) 2 x AA holder powers Pico + LEDs cleanly with fuse + switch.
  const aaPico = generate({ supply: 'aa-2x-3v', blocks: [{ block: 'pico-leds', ledCount: 2, ledColour: 'green' }] }, parts);
  assert.equal(aaPico.ok, true, aaPico.ok ? '' : aaPico.error);
  if (aaPico.ok) {
    ensureMeshes(aaPico.spec);
    const aaLaid = layoutBatch(aaPico.spec, parts, meshes, { baseSeed: 1, count: 3, budgetMs: 1000, earlyStop: true });
    assert.equal(checkCompleteness(aaLaid.best.spec, aaLaid.best.built, parts).ok, true);
    assert.equal(dangers(aaLaid.best.spec, aaLaid.best.built).length, 0);
  }

  // (d) Live Details power swap on our fun ready recipes (Light theremin -> bare 18650 CMOS TLC555; Reaction game -> Pico USB / coin refused).
  const thereminSpec: Spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/ready/light-theremin-3d.json'), 'utf8'));
  const toBare = swapCircuitSupply(thereminSpec, '18650-bare', parts, 'light-theremin-3d');
  assert.equal(toBare.ok, true, toBare.ok ? '' : toBare.error);
  if (toBare.ok) {
    assert.equal(detectCurrentPowerChoice(toBare.spec), '18650-bare');
    assert.match(toBare.spec.parts.find(p => p.type === 'ne555')?.label ?? '', /TLC555/i);
  }
  const reactSpec: Spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/ready/reaction-game-3d.json'), 'utf8'));
  assert.equal(detectCurrentPowerChoice(reactSpec), '18650-protected-5v');
  const reactToUsb = swapCircuitSupply(reactSpec, 'board-usb', parts, 'reaction-game-3d');
  assert.equal(reactToUsb.ok, true, reactToUsb.ok ? '' : reactToUsb.error);
  if (reactToUsb.ok) {
    assert.equal(selfPoweredBoardNote(reactToUsb.spec), "Powered through the Pico's USB plug");
    assert.equal(detectCurrentPowerChoice(reactToUsb.spec), 'board-usb');
  }
  const reactToCoin = swapCircuitSupply(reactSpec, 'coin-3v', parts, 'reaction-game-3d');
  assert.equal(reactToCoin.ok, false, 'swapping Pico reaction game to coin cell must be refused');
}
console.log('power choices & live swap checks passed');

// 3. 200 seeded generated circuits from "Make your own" (160 from Examples/generate + 40 from Pick parts/planCircuit).
//    Every single one must pass Rule 1 (a)-(f), including 0 faults!
function seededRng(seed: number): () => number {
  let s = ((Math.abs(seed) * 16807) % 2147483646) + 1;
  return () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
}

const rng = seededRng(20261229);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];

const SAFE_COLORS_5V: readonly LedColour[] = ['red', 'orange', 'yellow', 'green'];
const ALL_COLORS: readonly LedColour[] = ['red', 'orange', 'yellow', 'green', 'blue', 'white'];
const SPEEDS: readonly SpeedPreset[] = ['very-slow', 'slow', 'medium', 'fast', 'very-fast'];
const LED_SUPPLIES: readonly SupplyId[] = ['usb-5v-limited', '18650-protected-5v', '18650-bare', 'coin-3v', 'aa-2x-3v'];
const PICO_SUPPLIES: readonly SupplyId[] = ['usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'aa-2x-3v'];

function buildSeededMakeWish(seed: number): Wish {
  const bucket = seed % 10;
  if (bucket === 0 || bucket === 1) {
    const supply = pick(LED_SUPPLIES);
    const maxCount = supply === 'coin-3v' ? 2 : 3;
    const count = 1 + Math.floor(rng() * maxCount);
    const colors = supply === 'usb-5v-limited' || supply === '18650-protected-5v' ? ALL_COLORS : SAFE_COLORS_5V;
    return { supply, blocks: [{ block: 'led', ledCount: count, ledColour: pick(colors) }] };
  }
  if (bucket === 2 || bucket === 3) {
    const supply = pick(LED_SUPPLIES);
    const maxCount = supply === 'coin-3v' ? 2 : 3;
    const count = 1 + Math.floor(rng() * maxCount);
    const colors = supply === 'usb-5v-limited' || supply === '18650-protected-5v' ? ALL_COLORS : SAFE_COLORS_5V;
    return { supply, blocks: [{ block: 'button-led', ledCount: count, ledColour: pick(colors) }] };
  }
  if (bucket === 4 || bucket === 5) {
    const supply = pick(['usb-5v-limited', '18650-protected-5v', '18650-bare', 'coin-3v', 'aa-2x-3v'] as const);
    const count = supply === 'coin-3v' ? 1 : 1 + Math.floor(rng() * 2);
    const colors: readonly LedColour[] = supply === 'coin-3v' || supply === 'aa-2x-3v' ? ['red', 'orange', 'yellow'] : SAFE_COLORS_5V;
    return { supply, blocks: [{ block: 'ne555-blinker', ledCount: count, ledColour: pick(colors), speed: pick(SPEEDS) }] };
  }
  if (bucket === 6) {
    const supply = pick(PICO_SUPPLIES);
    const count = 1 + Math.floor(rng() * 3);
    return { supply, blocks: [{ block: 'pico-leds', ledCount: count, ledColour: pick(SAFE_COLORS_5V) }] };
  }
  if (bucket === 7) {
    const supply = pick(PICO_SUPPLIES);
    const count = 1 + Math.floor(rng() * 3);
    return { supply, blocks: [{ block: 'pico-button-leds', ledCount: count, ledColour: pick(SAFE_COLORS_5V) }] };
  }
  if (bucket === 8) {
    const supply = pick(PICO_SUPPLIES);
    return { supply, blocks: [{ block: 'pico-buzzer' }] };
  }
  // bucket 9: Pico screen / OLED / knob-dimmer / board-knob
  const pickKind = seed % 4;
  if (pickKind === 0) return { supply: pick(['usb-5v', 'usb-5v-limited', 'aa-2x-3v'] as const), blocks: [{ block: 'pico-screen' }] };
  if (pickKind === 1) return { supply: pick(['usb-5v', 'usb-5v-limited', 'aa-2x-3v'] as const), blocks: [{ block: 'pico-oled' }] };
  if (pickKind === 2) return { supply: pick(['usb-5v', 'usb-5v-limited', 'aa-2x-3v'] as const), blocks: [{ block: 'pico-knob-dimmer', ledCount: 2, ledColour: pick(SAFE_COLORS_5V) }] };
  return { supply: pick(['usb-5v', 'usb-5v-limited'] as const), blocks: [{ block: 'board-knob' }] };
}

const PICK_PILES: readonly PickItem[][] = [
  [{ type: 'kc-led-d5-0mm', count: 1 }],
  [{ type: 'kc-led-d5-0mm', count: 2 }, { type: 'kc-sw-push-6mm', count: 1 }],
  [{ type: 'kc-12x9-5rm7-6', count: 1 }, { type: 'kc-sw-push-6mm', count: 1 }],
  [{ type: 'ne555', count: 1 }, { type: 'kc-led-d5-0mm', count: 1 }],
  [{ type: 'kc-keystone-103-1x20mm', count: 1 }, { type: 'kc-led-d5-0mm', count: 1 }],
  [{ type: 'kc-keystone-2462-2xaa', count: 1 }, { type: 'kc-led-d5-0mm', count: 2 }],
  [{ type: 'kc-batteryholder-18650', count: 1 }, { type: 'kc-led-d5-0mm', count: 2 }],
  [{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-led-d5-0mm', count: 2 }, { type: 'kc-sw-push-6mm', count: 1 }],
  [{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-sw-push-6mm', count: 1 }],
  [{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-12x9-5rm7-6', count: 1 }],
  [{ type: 'af-5405-qtpy-esp32c3', count: 1 }, { type: 'mb-rotary-ec11e', count: 1 }],
  [{ type: 'kc-pico-2-w', count: 1 }, { type: 'af-4440-oled-0-91', count: 1 }],
  [{ type: 'kc-pico-2-w', count: 1 }, { type: 'af-6049-i2s-mic', count: 1 }],
  [{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-bourns-3386w-horizont', count: 1 }],
];

let passedGen = 0;
let passedPick = 0;
const genFailures: string[] = [];

// 160 seeded Examples circuits
for (let seed = 1; seed <= 160; seed++) {
  const wish = buildSeededMakeWish(seed);
  const res = generate(wish, parts);
  if (!res.ok) {
    genFailures.push(`seed ${seed} generate refused: ${res.error}`);
    continue;
  }
  ensureMeshes(res.spec);
  const laid = layoutBatch(res.spec, parts, meshes, {
    baseSeed: seed,
    count: 4,
    budgetMs: 900,
    earlyStop: true,
  });
  const best = laid.clean[0] ?? laid.best;
  const comp = checkCompleteness(best.spec, best.built, parts);
  if (!comp.ok) {
    genFailures.push(`seed ${seed} (${wish.blocks[0].block}/${wish.supply}): ${comp.failures.join('; ')}`);
    continue;
  }
  if (wish.supply !== '18650-bare') {
    const ds = dangers(best.spec, best.built);
    if (ds.length > 0) {
      genFailures.push(`seed ${seed} unexpected danger: ${ds[0]}`);
      continue;
    }
  }
  passedGen++;
}

// 40 seeded Pick-parts circuits
for (let idx = 0; idx < 40; idx++) {
  const seed = 161 + idx;
  const pile = PICK_PILES[idx % PICK_PILES.length];
  const planned = planCircuit(pile, parts);
  if (!planned.ok) {
    genFailures.push(`pick seed ${seed} refused: ${planned.error}`);
    continue;
  }
  ensureMeshes(planned.spec);
  const laid = layoutBatch(planned.spec, parts, meshes, {
    baseSeed: seed,
    count: 4,
    budgetMs: 900,
    earlyStop: true,
  });
  const best = laid.clean[0] ?? laid.best;
  const comp = checkCompleteness(best.spec, best.built, parts);
  if (!comp.ok) {
    genFailures.push(`pick seed ${seed}: ${comp.failures.join('; ')}`);
    continue;
  }
  const ds = dangers(best.spec, best.built);
  if (ds.length > 0) {
    genFailures.push(`pick seed ${seed} unexpected danger: ${ds[0]}`);
    continue;
  }
  passedPick++;
}

assert.deepEqual(genFailures, [], `${genFailures.length} generated circuits failed Rule 1:\n  ${genFailures.slice(0, 10).join('\n  ')}`);
assert.equal(passedGen + passedPick, 200, 'must verify exactly 200 seeded generated circuits');

const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
console.log(
  `complete: PASS — ${stillCount} still + ${movingCount} moving ready circuits, power choices & live swaps, and 200/200 seeded Make-your-own circuits (${passedGen} blocks + ${passedPick} pick-parts) passed Rule 1 in ${elapsedSec} s`,
);
