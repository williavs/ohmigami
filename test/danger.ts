// node test/danger.ts: the danger warning appears when it must, and only then.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from '../src/engine/index.ts';
import { dangers, powerWarnings } from '../src/checks/danger.ts';
import { computePowerBudget } from '../src/checks/power-budget.ts';
import { generate } from '../src/generate/index.ts';
import { buildSeededLayout } from '../src/make/layout.ts';
import type { Built, Spec } from '../src/types.ts';
const parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8')), load = (n: string): Spec => JSON.parse(fs.readFileSync(`test/specs/${n}-3d.json`, 'utf8'));
const at = (s: Spec) => dangers(s, build(s, parts, { mode: 'full', arrange: true })), clean = { nets: [], faults: [] };
const blink = load('555-blink'), pocket = load('esp32-pocket');
assert(dangers(blink, build(blink, parts, { mode: 'full', arrange: true, routing: 'harness' })).some(t => t.startsWith('A power wire is shorted')), 'the old wiring of blink shorts plus to ground');
assert.deepEqual(at(blink), [], 'the new wiring does not');
assert(at(pocket).some(t => t.includes('wired bare')), 'bare 18650');
assert.deepEqual(dangers(blink, clean), [], 'no faults, no cell: silent');
assert(['QT Py', '1.3 inch', 'order of its pins', 'which end is plus'].every(why => at(pocket).some(t => t.startsWith('Do not build with') && t.includes(why))), 'wrong or unproven parts are named');
const cell = pocket.parts.find(p => p.type === 'cell18650')!;
assert(dangers({ ...pocket, parts: [...pocket.parts, { ...cell, id: 'bat2' }] }, clean).some(t => t.startsWith('More than one')), 'two cells');
assert(dangers({ ...pocket, parts: [...pocket.parts, { ...cell, id: 'usb', type: 'power' }] }, clean).some(t => t.startsWith('Two power')), 'two sources');
const fault = (nets: string[], kind: 'short' | 'close') => ({ nets: [{ name: 'gnd', kind: 'gnd' }, { name: 'n1', kind: 'signal' }], faults: [{ kind, text: 'x', nets, parts: [] }] }) as unknown as Built;
assert.equal(dangers(blink, fault(['n1'], 'short')).length, 0, 'signal short: an ordinary fault');
assert.equal(dangers(blink, fault(['gnd'], 'close')).length, 0, 'close is not contact');
assert.equal(dangers(blink, fault(['gnd'], 'short')).length, 1);
assert(dangers(pocket, fault(['n1'], 'short'))[0].includes('catch fire'), 'the raw cell wire counts as power whatever its name');
// Bare plus without a limit warning check (never weakens dangers())
const lib = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const allParts = { ...parts, ...lib };
const blinkBuilt = build(blink, parts, { mode: 'full', arrange: true });
assert.equal(powerWarnings(blink, blinkBuilt).length, 1, 'un-fused 555-blink must warn on bare plus');
assert.match(powerWarnings(blink, blinkBuilt)[0], /^Bare plus without a limit:/);

const triple = load('pico-triple-blink');
const tripleBuilt = build(triple, parts, { mode: 'full', arrange: true });
assert.deepEqual(powerWarnings(triple, tripleBuilt), [], 'pico-triple-blink has no bare power rail');

const fused = generate({ supply: 'usb-5v-limited', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red' }] }, allParts);
assert.ok(fused.ok);
const fusedPlaced = buildSeededLayout(fused.spec, allParts, 1);
const fusedBuilt = build(fusedPlaced, allParts, { mode: 'full', arrange: false });
assert.deepEqual(dangers(fusedPlaced, fusedBuilt), [], 'fused 555 has no hard dangers');
assert.deepEqual(powerWarnings(fusedPlaced, fusedBuilt), [], 'fused 555 has a TR5 limiter before bare v5');

const fusedSwitched = generate({ supply: 'usb-5v-limited', powerSwitch: true, blocks: [{ block: 'button-led', ledCount: 2, ledColour: 'green' }] }, allParts);
assert.ok(fusedSwitched.ok);
const fusedSwPlaced = buildSeededLayout(fusedSwitched.spec, allParts, 1);
const fusedSwBuilt = build(fusedSwPlaced, allParts, { mode: 'full', arrange: false });
assert.deepEqual(powerWarnings(fusedSwPlaced, fusedSwBuilt), [], 'fused + switched button-led has fuse before switch and bare plus');

// USB-C circuit without fuse must explain what to plug into the USB-C socket and what to do first (no contradictory bench-only line, no v5/Rails jargon).
{
  const readyBlink: Spec = JSON.parse(fs.readFileSync('test/circuits/555-blink-3d.json', 'utf8'));
  const readyBlinkBuilt = build(readyBlink, allParts, { mode: 'full', arrange: false });
  const budgetLine = computePowerBudget(readyBlink, readyBlinkBuilt).summaryLine;
  assert(!/\bv5\b/i.test(budgetLine), `power summary must not expose raw v5: ${budgetLine}`);
  assert(!/\brails?\b/i.test(budgetLine), `power summary must not say Rails: ${budgetLine}`);
  const unfusedUsbc: Spec = {
    title: 'Unfused USB-C check',
    defaults: { lead_len_mm: 5, wire_dia_mm: 1 },
    config: { placed: true },
    parts: [
      { id: 'usb1', type: 'af-4090-usbc-breakout', pos: [-20, 0, 0], rot: [0, 0, 360] },
      { id: 'u1', type: 'ne555', pos: [10, 0, 0], rot: [0, 0, 360] },
    ],
    nets: [
      { name: 'v5', pins: [['usb1', 'VBUS'], ['u1', 'Vcc Supply Voltage']] },
      { name: 'gnd', pins: [['usb1', 'GND'], ['u1', 'Ground']] },
    ],
  };
  const unfusedWarnings = powerWarnings(unfusedUsbc, { nets: [{ name: 'v5', kind: 'pwr', dia: 1, paths: [], joints: [] }] });
  assert.equal(unfusedWarnings.length, 1);
  assert(unfusedWarnings[0].includes('USB-C socket'), 'USB-C warning must address the USB-C socket');
  assert(unfusedWarnings[0].includes('computer USB port'), 'USB-C warning must say what may be plugged in');
  assert(!/\bv5\b/i.test(unfusedWarnings[0]), 'warning must not print raw net name v5');
}

console.log('danger: all passed');
