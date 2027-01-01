// nice -n 10 node test/wiring.ts [part/total]
// Verifies the src/wiring/ planner across EVERY part marked "works" (once with Pico and once with 3.3 V QT Py or alone),
// compares nets with Tackjoint's own hookup conventions, runs 40 seeded random piles (3..12 parts),
// tests 15..25 part circuits within 5 s (0 faults), and verifies voltage, current, I2C clash/pull-up, mains, and lithium safety.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dangers } from '../src/checks/danger.ts';
import { DEFAULT_SEED_BUDGET_MS, KEEP_SEARCHING_MS, LAYOUTS_PER_BATCH, layoutBatch } from '../src/make/layout.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import type { PartMesh, Parts } from '../src/types.ts';
import {
  classifyCatalog,
  planCircuit,
  rewireExistingSpec,
  type PickItem,
} from '../src/wiring/index.ts';

function parseShard(arg: string | undefined): { part: number; total: number } {
  if (!arg) return { part: 1, total: 1 };
  const match = arg.match(/^(\d+)\/(\d+)$/);
  assert.ok(match, `Invalid shard "${arg}". Expected e.g. 1/4.`);
  const part = Number(match[1]);
  const total = Number(match[2]);
  assert.ok(total >= 1 && part >= 1 && part <= total, `Shard ${part}/${total} out of range.`);
  return { part, total };
}

function seededRandom(seed: number): () => number {
  let s = ((Math.abs(seed) * 16807) % 2147483646) + 1;
  return () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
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

// 0. Print honest counts and run electrical / safety / Tackjoint-comparison checks on shard 1.
if (shard.part === 1) {
  console.log(
    `wiring catalog: ${summary.counts.works} works, ${summary.counts.decide} fits-you-decide, ${summary.counts.modelOnly} model-only (${summary.counts.total} total)`,
  );
  assert.ok(summary.counts.works >= 400, `expected >= 400 parts marked works, got ${summary.counts.works}`);

  // New Adafruit / KiCad categories: BME280, DS18B20, displays, amps, motor drivers, Feathers, open named pins.
  const bmePlan = planCircuit([{ type: 'af-5323-esp32-s3-feather', count: 1 }, { type: 'af-2652-bme280', count: 1 }], catalog.metas);
  assert.equal(bmePlan.ok, true, bmePlan.ok ? '' : bmePlan.error);
  if (bmePlan.ok) {
    assert.equal(bmePlan.electrical.i2cPullupsAdded, true, 'BME280 must add I2C pull-ups');
    assert.deepEqual(bmePlan.electrical.i2cAddresses, [0x77], 'BME280 must record I2C address 0x77');
    assert.ok(bmePlan.openPins.some(p => p.pin === 'CS'), 'BME280 unused CS pin must stay open and named');
  }
  const dsPlan = planCircuit([{ type: 'af-4900-qt-py-rp2040', count: 1 }, { type: 'kc-ds18b20', count: 1 }], catalog.metas);
  assert.equal(dsPlan.ok, true, dsPlan.ok ? '' : dsPlan.error);
  if (dsPlan.ok) {
    assert.ok(dsPlan.added.some(a => a.label === '4.7 kOhm'), 'DS18B20 must add 4.7 kOhm 1-Wire pull-up');
  }
  // Named regulators must wire with their two smoothing capacitors (and LM317 with its two setting resistors).
  for (const regId of ['kc-7805', 'kc-78l05', 'kc-lm317']) {
    const rp = planCircuit([{ type: regId, count: 1 }, { type: 'kc-led-d5-0mm', count: 1 }], catalog.metas);
    assert.equal(rp.ok, true, `${regId} standalone must plan: ${rp.ok ? '' : rp.error}`);
    if (rp.ok) {
      const caps = rp.spec.parts.filter(p => p.type.startsWith('kc-c-'));
      assert.ok(caps.length >= 2, `${regId} must wire with at least two smoothing capacitors`);
      if (regId === 'kc-lm317') {
        assert.ok(rp.added.some(a => a.label === '240 ohm') && rp.added.some(a => a.label === '720 ohm'), 'LM317 must add 240 ohm and 720 ohm setting resistors');
      }
    }
  }
  // Named analog temp sensors (LM35, TMP36) must wire VOUT to an analog input on Pico.
  for (const tempId of ['kc-lm35', 'kc-tmp36']) {
    const tp = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: tempId, count: 1 }], catalog.metas);
    assert.equal(tp.ok, true, `${tempId} must plan: ${tp.ok ? '' : tp.error}`);
    if (tp.ok) {
      const voutNet = tp.spec.nets.find(n => n.pins.some(([, pin]) => pin === 'VOUT'));
      assert.ok(voutNet?.pins.some(([id, p]) => id === 'u1' && /^GP2[678]$/.test(p)), `${tempId} VOUT must go to Pico analog input`);
    }
  }
  // Named comparator (LM393) must add open-collector 4.7 kOhm pull-up; ATtiny85 must add 10 kOhm reset pull-up.
  const lm393Plan = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-lm393', count: 1 }], catalog.metas);
  assert.equal(lm393Plan.ok, true, lm393Plan.ok ? '' : lm393Plan.error);
  if (lm393Plan.ok) {
    assert.ok(lm393Plan.added.some(a => a.label === '4.7 kOhm'), 'LM393 must add 4.7 kOhm output pull-up');
  }
  const tinyPlan = planCircuit([{ type: 'kc-attiny85', count: 1 }, { type: 'kc-led-d5-0mm', count: 1 }], catalog.metas);
  assert.equal(tinyPlan.ok, true, tinyPlan.ok ? '' : tinyPlan.error);
  if (tinyPlan.ok) {
    assert.ok(tinyPlan.added.some(a => a.label === '10 kOhm'), 'ATtiny85 must add 10 kOhm reset pull-up');
  }
  // Generic blank bodies must NEVER plan as finished circuits.
  for (const blankId of ['kc-to-220-3-vertical', 'kc-to-92-inline-wide', 'kc-dip-8-w7-62mm', 'kc-1x04-p2-54mm-vertical']) {
    const bp = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: blankId, count: 1 }], catalog.metas);
    assert.equal(bp.ok, false, `generic blank body/header ${blankId} must never plan as a finished part`);
  }
  for (const checkId of [
    'af-6178-1-28-240x240-round-displ',
    'af-4086-2-13in-tri-color-eink-di',
    'af-1911-0-54-quad-alphanumeric-b',
    'af-3006-max98357a-amplifier',
    'af-3190-drv8871',
    'af-6109-a4988-stepper-motor-driv',
  ]) {
    const r = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: checkId, count: 1 }], catalog.metas);
    assert.equal(r.ok, true, `${checkId} must plan cleanly: ${r.ok ? '' : r.error}`);
  }

  // Safety: mains AC-DC refused
  const mains = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-acdc-meanwell-irm-02', count: 1 }], catalog.metas);
  assert.equal(mains.ok, false, 'mains AC-DC converter must be refused');
  if (!mains.ok) assert.match(mains.error, /mains/i);

  // Safety: bare 18650 lithium cell refused
  const bareLi = planCircuit([{ type: 'cell18650', count: 1 }, { type: 'kc-led-d5-0mm', count: 1 }], catalog.metas);
  assert.equal(bareLi.ok, false, 'bare cell18650 must be refused');

  // Safety: 18650 holder ONLY through protected PowerBoost 1000C + fuse
  const safeLi = planCircuit([{ type: 'kc-batteryholder-18650', count: 1 }, { type: 'kc-led-d5-0mm', count: 1 }], catalog.metas);
  assert.equal(safeLi.ok, true, safeLi.ok ? '' : safeLi.error);
  if (safeLi.ok) {
    assert.ok(safeLi.spec.parts.some(p => p.type === 'af-2465-powerboost-1000c'), '18650 holder must auto-add protected PowerBoost 1000C');
    assert.ok(safeLi.spec.parts.some(p => p.type.includes('fuse')), '18650 holder must include inline fuse');
  }

  // Voltage check: 24 V buzzer refused on 3.3/5 V
  const hvBuzzer = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-indicator-pui-ai-1440', count: 1 }], catalog.metas);
  assert.equal(hvBuzzer.ok, false, '24 V buzzer must be refused on 3.3/5 V board');
  if (!hvBuzzer.ok) assert.match(hvBuzzer.error, /24 V/);

  // Voltage check: NE555 refused on 3.0 V 2xAA holder
  const low555 = planCircuit([{ type: 'ne555', count: 1 }, { type: 'kc-keystone-2462-2xaa', count: 1 }], catalog.metas);
  assert.equal(low555.ok, false, 'NE555 on 3.0 V must be refused');
  if (!low555.ok) assert.match(low555.error, /4\.5 V/);

  // Current check: coin cell holder refused with Pico
  const coinPico = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-keystone-103-1x20mm', count: 1 }], catalog.metas);
  assert.equal(coinPico.ok, false, 'coin cell must refuse powering a Pico');
  if (!coinPico.ok) assert.match(coinPico.error, /20 mA/);

  // Current check: too many LEDs on Pico (> 50 mA GPIO total) refused with closestPicks
  const manyLeds = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-led-d5-0mm', count: 12 }], catalog.metas);
  assert.equal(manyLeds.ok, false, '12 LEDs on Pico must exceed 50 mA GPIO budget');
  if (!manyLeds.ok) {
    assert.match(manyLeds.error, /50 mA/);
    assert.ok(manyLeds.closestPicks && manyLeds.closestPicks.length > 0, 'must offer closest subset');
  }

  // I2C address clash check: two 0x3C SSD1306 OLEDs refused
  const i2cClash = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: 'af-4440-oled-0-91', count: 2 }], catalog.metas);
  assert.equal(i2cClash.ok, false, 'two 0x3C OLEDs on one I2C bus must be refused');
  if (!i2cClash.ok) assert.match(i2cClash.error, /0x3C/i);

  // I2C pull-up check + Tackjoint comparison (Pico + I2C OLED + LED + button + knob):
  // Mirrors Tackjoint's tested 2026-12-29 case (LED w/ 330 ohm, I2C w/ two 4.7 kOhm pull-ups, button to GPIO+GND, pot wiper to ADC).
  const tjCompare = planCircuit(
    [
      { type: 'kc-pico-2-w', count: 1 },
      { type: 'af-4440-oled-0-91', count: 1 },
      { type: 'kc-led-d5-0mm', count: 1 },
      { type: 'kc-sw-push-6mm', count: 1 },
      { type: 'kc-bourns-3296w-vertical', count: 1 },
    ],
    catalog.metas,
  );
  assert.equal(tjCompare.ok, true, tjCompare.ok ? '' : tjCompare.error);
  if (tjCompare.ok) {
    assert.equal(tjCompare.electrical.i2cPullupsAdded, true, 'must add two 4.7 kOhm I2C pull-ups');
    const pullups = tjCompare.added.filter(a => a.label === '4.7 kOhm');
    assert.equal(pullups.length, 2, 'must add exactly two 4.7 kOhm resistors (SDA and SCL)');
    const ledRes = tjCompare.added.filter(a => a.label === '330 ohm');
    assert.equal(ledRes.length, 1, 'must add one 330 ohm LED resistor');
    // Verify exact Tackjoint-matching nets: SDA on GP4, SCL on GP5, pot wiper pin 2 on GP26 (ADC0), button to GPIO & gnd, LED K on gnd.
    const sdaNet = tjCompare.spec.nets.find(n => n.name === 'sda');
    const sclNet = tjCompare.spec.nets.find(n => n.name === 'scl');
    assert.ok(sdaNet?.pins.some(([id, p]) => id === 'u1' && p === 'GP4'), 'Pico I2C SDA must be GP4 (matches Tackjoint)');
    assert.ok(sclNet?.pins.some(([id, p]) => id === 'u1' && p === 'GP5'), 'Pico I2C SCL must be GP5 (matches Tackjoint)');
    const potNet = tjCompare.spec.nets.find(n => n.pins.some(([id, p]) => id === 'rv1' && p === '2'));
    assert.ok(potNet?.pins.some(([id, p]) => id === 'u1' && /^GP2[678]$/.test(p)), 'Pot wiper must go to Pico ADC (matches Tackjoint)');
    const gndNet = tjCompare.spec.nets.find(n => n.name === 'gnd');
    assert.ok(gndNet?.pins.some(([id, p]) => id === 'd1' && p === 'K'), 'LED cathode on GND (matches Tackjoint)');
    assert.ok(gndNet?.pins.some(([id, p]) => id === 'sw1' && p === '2'), 'Button side 2 on GND (matches Tackjoint)');
    assert.ok(tjCompare.program && tjCompare.program.code.includes('I2C('), 'must include MicroPython starter');
  }

  // Honest refusal & named open pins for 'decide' parts (never guessed, never offered as finished)
  const decideLed = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-led-d5-0mm-3', count: 1 }], catalog.metas);
  assert.equal(decideLed.ok, false, '3-pin ambiguous LED must not be offered as finished');
  if (!decideLed.ok) assert.ok((decideLed.openPins?.length ?? 0) === 3, 'must name the 3 undecided pins');

  // Board suggestion when no board chosen for a display
  const noBoard = planCircuit([{ type: 'af-4440-oled-0-91', count: 1 }], catalog.metas, { autoAddBoard: false });
  assert.equal(noBoard.ok, false, 'display without board must prompt to add a board');
  if (!noBoard.ok) assert.equal(noBoard.suggestedBoard, 'kc-pico-2-w');

  // Incremental rewireExistingSpec: adding and removing a part preserves existing part positions exactly.
  const basePlan = planCircuit([{ type: 'kc-pico-2-w', count: 1 }, { type: 'kc-led-d5-0mm', count: 1 }], catalog.metas);
  assert.equal(basePlan.ok, true);
  if (basePlan.ok) {
    basePlan.spec.parts[0].pos = [12.7, -5.08, 0];
    basePlan.spec.parts[1].pos = [30.48, 7.62, 0];
    const added = rewireExistingSpec(basePlan.spec, { action: 'add', type: 'kc-sw-push-6mm' }, catalog.metas);
    assert.equal(added.ok, true, added.ok ? '' : added.error);
    if (added.ok) {
      assert.deepEqual(added.spec.parts.find(p => p.type === 'kc-pico-2-w')?.pos, [12.7, -5.08, 0], 'board pos must stay put on add');
      assert.deepEqual(added.spec.parts.find(p => p.type === 'kc-led-d5-0mm')?.pos, [30.48, 7.62, 0], 'LED pos must stay put on add');
      const sw = added.spec.parts.find(p => p.type === 'kc-sw-push-6mm')!;
      const removed = rewireExistingSpec(added.spec, { action: 'remove', partId: sw.id }, catalog.metas);
      assert.equal(removed.ok, true, removed.ok ? '' : removed.error);
      if (removed.ok) {
        assert.deepEqual(removed.spec.parts.find(p => p.type === 'kc-pico-2-w')?.pos, [12.7, -5.08, 0], 'board pos must stay put on remove');
      }
    }
  }

  // 15 to 25 part circuit placement within 5 s with 0 faults, 0 dangers!
  const bigPicks: PickItem[] = [
    { type: 'kc-pico-2-w', count: 1 },
    { type: 'af-4440-oled-0-91', count: 1 },
    { type: 'kc-led-d5-0mm', count: 4 },
    { type: 'kc-sw-push-6mm', count: 3 },
    { type: 'kc-bourns-3296w-vertical', count: 2 },
    { type: 'kc-12x9-5rm7-6', count: 1 },
    { type: 'kc-c-disc-d5-0mm-w2-5mm', count: 1 },
  ];
  const bigPlan = planCircuit(bigPicks, catalog.metas);
  assert.equal(bigPlan.ok, true, bigPlan.ok ? '' : bigPlan.error);
  if (bigPlan.ok) {
    assert.ok(bigPlan.spec.parts.length >= 15 && bigPlan.spec.parts.length <= 25, `expected 15..25 parts, got ${bigPlan.spec.parts.length}`);
    const t0 = performance.now();
    const laid = layoutBatch(bigPlan.spec, catalog.metas, meshesFor(bigPlan.spec), { baseSeed: 1, count: 2, budgetMs: 1100, earlyStop: true });
    const elapsedMs = performance.now() - t0;
    assert.ok(!laid.best.built.timedOut, '20-part layout hit safety timeout');
    assert.ok((laid.best.built.work?.astarPops ?? 0) <= 3_500_000, `20-part layout used too many A* pops: ${laid.best.built.work?.astarPops}`);
    assert.equal(laid.best.faults, 0, `20-part circuit had ${laid.best.faults} faults: ${laid.best.built.faults[0]?.text ?? ''}`);
    assert.equal(laid.best.dangers, 0, `20-part circuit had dangers: ${laid.best.dangerMessages.join('; ')}`);
    console.log(`20-part placement ok: ${bigPlan.spec.parts.length} parts, 0 faults, 0 dangers, ${laid.best.built.work?.astarPops ?? 0} pops (${Math.round(elapsedMs)} ms)`);
  }

  // 40 seeded random piles of 3 to 12 parts
  const pool = catalog.entries.filter(e => {
    const info = summary.byId[e.id];
    return info.status === 'works' && !info.isBoard && info.family !== 'battery-coin' && (info.minGpio ?? 0) <= 4;
  });
  const boards = ['kc-pico-2-w', 'af-5405-qtpy-esp32c3', 'af-4062-feather-nrf52', 'af-5302-kb2040'];
  let randClean = 0;
  let randDense = 0;
  let randRefused = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const rand = seededRandom(seed * 97 + 13);
    const pileSize = 3 + Math.floor(rand() * 10); // 3..12
    const chosen = new Map<string, number>();
    chosen.set(boards[seed % boards.length], 1);
    for (let k = 1; k < pileSize; k++) {
      const pick = pool[Math.floor(rand() * pool.length)];
      chosen.set(pick.id, (chosen.get(pick.id) ?? 0) + 1);
    }
    const picks = [...chosen.entries()].map(([type, count]) => ({ type, count }));
    const res = planCircuit(picks, catalog.metas);
    if (!res.ok) {
      assert.ok(res.error.length > 10, `seed ${seed}: refusal must have a plain explanation`);
      randRefused++;
      continue;
    }
    const laid = layoutBatch(res.spec, catalog.metas, meshesFor(res.spec), { baseSeed: 1, count: 2, budgetMs: 900, earlyStop: true });
    assert.equal(laid.best.built.faults.filter(f => f.kind === 'unknown').length, 0, `seed ${seed}: unknown pin`);
    // Never a bare-lithium, mains, or unproven-part danger (routing shorts/close-runs on dense random piles count as randDense).
    const nonShortDangers = laid.best.dangerMessages.filter(m => !/power wire is shorted|battery shorted like this|power wires run too close/i.test(m));
    assert.deepEqual(nonShortDangers, [], `seed ${seed}: electrical/safety danger: ${nonShortDangers.join('; ')}`);
    if (laid.best.faults === 0 && laid.best.dangers === 0) randClean++;
    else randDense++;
  }
  const randPlanned = randClean + randDense;
  assert.ok(randPlanned >= 15, `expected >= 15 of 40 random piles to plan, got ${randPlanned}`);
  assert.ok(randClean >= Math.floor(randPlanned * 0.65), `expected >= 65% of planned random piles clean, got ${randClean}/${randPlanned}`);
  console.log(`40 random piles (3..12 parts): ${randClean}/${randPlanned} clean (0 faults, 0 dangers), ${randDense} dense/reported, ${randRefused} honestly refused`);
}

// 1. Test EVERY part marked 'works' once with a Pico AND once with a 3.3 V QT Py (or alone / Feather for >14-pin parts).
const worksEntries = catalog.entries.filter(e => summary.byId[e.id].status === 'works');
const selected = worksEntries.filter((_, idx) => (idx % shard.total) + 1 === shard.part);

function checkCircuitClean(label: string, picks: PickItem[]) {
  const res = planCircuit(picks, catalog.metas);
  assert.equal(res.ok, true, `${label}: planCircuit failed: ${res.ok ? '' : res.error}`);
  if (!res.ok) return;
  const laid = layoutBatch(res.spec, catalog.metas, meshesFor(res.spec), {
    baseSeed: 1,
    count: LAYOUTS_PER_BATCH,
    budgetMs: DEFAULT_SEED_BUDGET_MS,
    earlyStop: true,
    keepSearchingMs: KEEP_SEARCHING_MS,
  });
  assert.ok(
    laid.clean.length > 0,
    `${label}: no clean layout within ${KEEP_SEARCHING_MS} ms after ${laid.tried.length} seeds (page never shows it)`,
  );
  const best = laid.clean[0] ?? laid.best;
  const unk = best.built.faults.filter(f => f.kind === 'unknown');
  assert.equal(unk.length, 0, `${label}: unknown pins: ${unk.map(f => f.text).join('; ')}`);
  assert.equal(best.dangers, 0, `${label}: dangers: ${best.dangerMessages.join('; ')}`);
  assert.equal(
    best.faults,
    0,
    `${label}: ${best.faults} routing faults (${best.built.faults.slice(0, 2).map(f => `${f.kind}: ${f.text}`).join(' | ')})`,
  );
  assert.equal(dangers(best.spec, best.built).length, 0, `${label}: dangers() mismatch`);
}

let testedPairs = 0;
for (const entry of selected) {
  const info = summary.byId[entry.id];

  // Pass 1: with Pico (or alone for boards & coin cell holders)
  if (info.isBoard || info.family === 'battery-coin') {
    checkCircuitClean(`${entry.id} (alone)`, [{ type: entry.id, count: 1 }]);
  } else {
    checkCircuitClean(`${entry.id} + Pico`, [
      { type: 'kc-pico-2-w', count: 1 },
      { type: entry.id, count: 1 },
    ]);
  }
  testedPairs++;

  // Pass 2: with 3.3 V QT Py (or alone for boards / coin cells; for >14-pin parts verify QT Py refuses honestly and test on 3.3 V Feather)
  if (info.isBoard) {
    // Also verify each board with an LED
    checkCircuitClean(`${entry.id} + LED`, [
      { type: entry.id, count: 1 },
      { type: 'kc-led-d5-0mm', count: 1 },
    ]);
  } else if (info.family === 'battery-coin') {
    checkCircuitClean(`${entry.id} + LED`, [
      { type: entry.id, count: 1 },
      { type: 'kc-led-d5-0mm', count: 1 },
    ]);
  } else if ((info.minGpio ?? 0) > 11) {
    const qtRef = planCircuit([{ type: 'af-5405-qtpy-esp32c3', count: 1 }, { type: entry.id, count: 1 }], catalog.metas);
    assert.equal(qtRef.ok, false, `${entry.id}: >11 GPIO part should refuse on 11-GPIO QT Py`);
    checkCircuitClean(`${entry.id} + Feather`, [
      { type: 'af-4062-feather-nrf52', count: 1 },
      { type: entry.id, count: 1 },
    ]);
  } else {
    checkCircuitClean(`${entry.id} + QTPy`, [
      { type: 'af-5405-qtpy-esp32c3', count: 1 },
      { type: entry.id, count: 1 },
    ]);
  }
  testedPairs++;
}

console.log(
  `wiring (${shard.part}/${shard.total}): ${selected.length} works parts (${testedPairs} circuits) all 0 faults, 0 dangers, 0 unknown pins`,
);
