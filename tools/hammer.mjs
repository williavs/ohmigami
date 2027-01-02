// Hammers the real page in headless Chrome like an impatient person, and fails on the first error or invariant break.
// A page must already be served.
// node tools/hammer.mjs [http://127.0.0.1:5210] [seed] [seconds] [width] [height]
import fs from 'node:fs';
import os from 'node:os';
import { launchHeadlessChrome } from './chrome-lifecycle.mjs';

const [
  address = 'http://127.0.0.1:5210',
  seed = '1',
  seconds = '60',
  width = '1456',
  height = '812',
] = process.argv.slice(2);

const baseAddress = address.replace(/\/+$/, '');
let state = (Math.abs(Number(seed) || 1) * 48271) % 2147483647 || 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const pick = list => list[Math.floor(random() * list.length)];
const wait = ms => new Promise(done => setTimeout(done, ms));

const { port, attachSocket, cleanup } = launchHeadlessChrome({
  prefix: 'hammer-',
  width: +width,
  height: +height,
  extraArgs: ['--enable-precise-memory-info'],
});
let socket;

let tab;
for (let i = 0; i < 60 && !tab; i++) {
  await wait(250);
  tab = await fetch(`http://127.0.0.1:${port}/json`)
    .then(r => r.json())
    .then(list => list.find(t => t.type === 'page'))
    .catch(() => undefined);
}
if (!tab) {
  cleanup();
  console.error('hammer: Chrome never opened a debugging tab');
  process.exit(1);
}

const open = new Map();
const log = [];
/** True once the page is idle: no build checking and the #guide button (disabled while busy) is enabled. */
const pageSettled = () => run(`return !(Boolean(studio?.checking) || Boolean(document.querySelector('#guide')?.disabled))`).catch(() => true);
const errors = [];
let msgId = 0;

for (let attempt = 0; attempt < 5; attempt++) {
  try {
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    attachSocket(socket);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    break;
  } catch (err) {
    if (attempt === 4) {
      cleanup();
      console.error(`hammer: could not connect CDP WebSocket: ${err}`);
      process.exit(1);
    }
    await wait(300);
  }
}

const consoleErrors = [];
const http404s = [];
let expectingFileError = false;
socket.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error' && !expectingFileError) {
    const desc = (m.params.args ?? []).map(a => a.description ?? a.value ?? '').join(' ').trim();
    if (desc) consoleErrors.push(desc);
  } else if (m.method === 'Network.responseReceived' && m.params.response?.status === 404) {
    http404s.push(m.params.response.url);
    errors.push(`HTTP 404: ${m.params.response.url}`);
  }
  open.get(m.id)?.(m.result);
  open.delete(m.id);
};

const send = (method, params = {}, timeoutMs = 15_000) =>
  new Promise((resolve, reject) => {
    const id = ++msgId;
    const timer = setTimeout(() => {
      open.delete(id);
      reject(new Error(`CDP timeout on ${method}`));
    }, timeoutMs);
    open.set(id, result => {
      clearTimeout(timer);
      resolve(result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });

const run = async (expression, timeoutMs = 12_000) => {
  const res = await send(
    'Runtime.evaluate',
    { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (res?.exceptionDetails) {
    errors.push(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    return undefined;
  }
  return res?.result?.value;
};

const mouse = (type, x, y, buttons = 0) =>
  send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: buttons || type === 'mouseReleased' ? 'left' : 'none',
    buttons,
    clickCount: type === 'mouseMoved' ? 0 : 1,
  });

const touch = (type, touchPoints) =>
  send('Input.dispatchTouchEvent', { type, touchPoints });

const press = selector =>
  run(`const all=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.offsetParent&&!e.disabled);const e=all[Math.floor(${random()}*all.length)];e?.click();return !!e`);

const choose = selector =>
  run(`const s=document.querySelector(${JSON.stringify(selector)});if(!s?.offsetParent)return false;const en=[...s.options].filter(o=>!o.disabled);if(!en.length)return false;s.value=en[Math.floor(${random()}*en.length)].value;s.dispatchEvent(new Event('change',{bubbles:true}));return true`);

const curW = +width;
const curH = +height;

await send('Runtime.enable');
await send('Page.enable');
await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: curW,
  height: curH,
  deviceScaleFactor: 1,
  mobile: false,
});
await send('Page.navigate', { url: `${baseAddress}/?hammer=${seed}` });

// Wait for studio to finish initial load.
let ready = false;
for (let i = 0; i < 60 && !ready; i++) {
  await wait(250);
  ready = Boolean(await run(`return Boolean(window.studio?.spec && window.studio?.last)`).catch(() => false));
}
if (!ready) {
  cleanup();
  console.error('hammer: studio did not initialize within 15s');
  process.exit(1);
}

// Install rAF freeze observer, invariant checker, and stub popup/alert.
await run(`
  window.__hammer = {
    worst: 0,
    longTask: 0,
    paused: false,
    was: performance.now(),
    reset() { this.worst = 0; this.longTask = 0; this.was = performance.now(); },
    pause() { this.paused = true; },
    resume() { this.paused = false; this.was = performance.now(); },
  };
  if (typeof PerformanceObserver === 'function') {
    try {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (!window.__hammer.paused) {
            window.__hammer.longTask = Math.max(window.__hammer.longTask, entry.duration);
          }
        }
      }).observe({ entryTypes: ['longtask'] });
    } catch {}
  }
  const tick = () => {
    const now = performance.now();
    if (!window.__hammer.paused) {
      window.__hammer.worst = Math.max(window.__hammer.worst, now - window.__hammer.was);
    }
    window.__hammer.was = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.open = () => ({});
  window.alert = () => {};

  const DEG2RAD = Math.PI / 180;
  function rotPt(rot, p) {
    if (!rot || (!rot[0] && !rot[1] && !rot[2])) return [p[0], p[1], p[2]];
    const ax = rot[0] * DEG2RAD, ay = rot[1] * DEG2RAD, az = rot[2] * DEG2RAD;
    const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay), cz = Math.cos(az), sz = Math.sin(az);
    return [
      (cy * cz) * p[0] + (-cy * sz) * p[1] + sy * p[2],
      (cx * sz + sx * sy * cz) * p[0] + (cx * cz - sx * sy * sz) * p[1] + (-sx * cy) * p[2],
      (sx * sz - cx * sy * cz) * p[0] + (sx * cz + cx * sy * sz) * p[1] + (cx * cy) * p[2],
    ];
  }
  function ptSegDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const l2 = dx * dx + dy * dy + dz * dz;
    if (l2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy + (p[2] - a[2]) * dz) / l2));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy), p[2] - (a[2] + t * dz));
  }

  window.__checkInvariants = () => {
    const s = window.studio;
    if (!s?.spec || !s?.last) return 'studio state missing';
    const errEl = document.querySelector('#error');
    if (errEl && !errEl.hidden && errEl.textContent.trim()) return 'error box: ' + errEl.textContent.trim();

    // Status honesty: never "No faults" or lit lamp while still checking.
    if (s.checking) {
      const lamp = document.querySelector('#status-lamp');
      const label = lamp?.querySelector('.wire-lamp-label')?.textContent ?? '';
      if (lamp?.classList.contains('lit') || /^no faults/i.test(label.trim())) {
        return 'showed No faults while still checking: ' + label;
      }
    }

    // Parts on screen equal parts in the circuit.
    const specIds = s.spec.parts.map(p => p.id).sort();
    const meshIds = [...s.meshIds].sort();
    if (specIds.length !== meshIds.length || specIds.some((id, idx) => id !== meshIds[idx])) {
      return 'parts on screen (' + meshIds.length + ') != parts in circuit (' + specIds.length + ')';
    }

    // No NaN/Infinity in any position (spec parts, built parts, wires, joints, supports, camera).
    for (const p of s.spec.parts) {
      if (!p.pos.every(Number.isFinite)) return 'NaN in spec part pos ' + p.id;
      if (p.rot && !p.rot.every(Number.isFinite)) return 'NaN in spec part rot ' + p.id;
    }
    for (const p of s.last.parts) {
      if (!p.pos.every(Number.isFinite) || !p.rot.every(Number.isFinite) || !p.box.every(Number.isFinite)) {
        return 'NaN in built part ' + p.id;
      }
    }
    for (const net of s.last.nets) {
      for (const path of net.paths) {
        for (const pt of path) if (!pt.every(Number.isFinite)) return 'NaN in wire ' + net.name;
      }
      for (const pt of net.joints) if (!pt.every(Number.isFinite)) return 'NaN in joint ' + net.name;
    }
    for (const sup of s.last.supports) {
      for (const path of sup.paths) {
        for (const pt of path) if (!pt.every(Number.isFinite)) return 'NaN in support path';
      }
      for (const pt of sup.joints) if (!pt.every(Number.isFinite)) return 'NaN in support joint';
    }
    if (!s.cameraPos.every(Number.isFinite)) return 'NaN in camera position';

    // Every wire end on its pin (for every non-open net when built parts match spec parts).
    const builtById = new Map(s.last.parts.map(p => [p.id, p]));
    const inSync = !s.checking &&
      s.spec.parts.length === s.last.parts.length &&
      s.spec.parts.every(p => {
        const bp = builtById.get(p.id);
        return (
          bp &&
          bp.type === p.type &&
          Boolean(bp.header_pins) === Boolean(p.header_pins) &&
          Math.hypot(bp.pos[0] - p.pos[0], bp.pos[1] - p.pos[1], bp.pos[2] - p.pos[2]) < 0.01
        );
      });
    if (inSync) {
      const openNets = new Set(s.last.faults.filter(f => f.kind === 'open' || f.kind === 'unknown').flatMap(f => f.nets));
      const leadLen = s.spec.defaults?.lead_len_mm ?? 5;
      for (const net of s.last.nets) {
        if (openNets.has(net.name)) continue;
        const snet = s.spec.nets.find(n => n.name === net.name);
        if (!snet) continue;
        for (const [pid, pinName] of snet.pins) {
          const bp = builtById.get(pid);
          const sp = s.spec.parts.find(p => p.id === pid);
          const meta = bp ? (sp && s.effectiveMeta ? s.effectiveMeta(sp) : s.metas[bp.type]) : undefined;
          if (!bp || !meta) continue;
          let pt = meta.pins.find(([n]) => n === pinName)?.[1];
          if (!pt && bp.type === 'power') pt = /gnd|vss|0v/i.test(pinName) ? [1.27, 0, -leadLen] : [-1.27, 0, -leadLen];
          if (!pt) continue;
          if (leadLen !== 5 && meta.footprint === undefined) {
            if (pt[2] === -5) pt = [pt[0], pt[1], -leadLen];
            else if (pt[2] === 0 && Math.abs(pt[1]) === 7) pt = [pt[0], Math.sign(pt[1]) * (2 + leadLen), 0];
          }
          const w = rotPt(bp.rot, pt);
          const tip = [bp.pos[0] + w[0], bp.pos[1] + w[1], bp.pos[2] + w[2]];
          let best = Infinity;
          for (const path of net.paths) {
            for (let k = 0; k < path.length - 1; k++) {
              const d = ptSegDist(tip, path[k], path[k + 1]);
              if (d < best) best = d;
            }
            if (path.length === 1) best = Math.min(best, Math.hypot(tip[0] - path[0][0], tip[1] - path[0][1], tip[2] - path[0][2]));
          }
          if (best > 0.35) return 'wire ' + net.name + ' missed pin ' + pid + '.' + pinName + ' by ' + best.toFixed(2) + ' mm';
        }
      }
    }
    return '';
  };
`);

/** Find screen coordinates of a grabbable part on the canvas. */
async function findPartOnScreen() {
  for (let i = 0; i < 30; i++) {
    const x = curW * (0.2 + random() * 0.6);
    const y = curH * (0.2 + random() * 0.45);
    await mouse('mouseMoved', x, y);
    if (await run(`return document.querySelector('#view').style.cursor==='grab'`)) {
      return { x, y, found: true };
    }
  }
  return { x: curW * 0.5, y: curH * 0.4, found: false };
}

/** Drag a part, checking that the netlist never changes by dragging. */
async function drag(steps, mode = 'shake') {
  const netsBefore = await run(`return JSON.stringify(studio.spec.nets)`);
  const start = await findPartOnScreen();
  let { x, y } = start;
  await mouse('mousePressed', x, y, 1);
  if (mode === 'far') {
    const cornerX = random() < 0.5 ? 12 : curW - 12;
    const cornerY = random() < 0.5 ? 70 : curH - 120;
    for (let i = 1; i <= 25; i++) {
      const tx = x + ((cornerX - x) * i) / 25;
      const ty = y + ((cornerY - y) * i) / 25;
      await mouse('mouseMoved', tx, ty, 1);
    }
    await wait(60);
    for (let i = 1; i <= 25; i++) {
      const tx = cornerX + ((start.x - cornerX) * i) / 25;
      const ty = cornerY + ((start.y - cornerY) * i) / 25;
      await mouse('mouseMoved', tx, ty, 1);
    }
    x = start.x;
    y = start.y;
  } else {
    for (let i = 0; i < steps; i++) {
      x = Math.min(curW - 8, Math.max(8, x + (random() - 0.5) * 60));
      y = Math.min(curH - 8, Math.max(8, y + (random() - 0.5) * 60));
      await mouse('mouseMoved', x, y, 1);
    }
  }
  await mouse('mouseReleased', x, y);
  const netsAfter = await run(`return JSON.stringify(studio.spec.nets)`);
  if (netsBefore !== netsAfter) {
    errors.push('netlist changed during drag');
  }
}

/** Touch drag and two-finger pinch/zoom/interrupted-drag. */
async function touchAndTwoFingers() {
  const netsBefore = await run(`return JSON.stringify(studio.spec.nets)`);
  const start = await findPartOnScreen();
  // Single-finger touch drag on part
  await touch('touchStart', [{ x: start.x, y: start.y, id: 1 }]);
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', [{ x: start.x + i * 5, y: start.y + (i % 2 ? 4 : -4), id: 1 }]);
  }
  // Drop second finger mid-drag -> two-finger pinch
  const f1x = start.x + 50, f1y = start.y;
  const f2x = Math.max(20, start.x - 40), f2y = Math.max(80, start.y - 30);
  await touch('touchStart', [
    { x: f1x, y: f1y, id: 1 },
    { x: f2x, y: f2y, id: 2 },
  ]);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', [
      { x: Math.min(curW - 10, f1x + i * 6), y: f1y, id: 1 },
      { x: Math.max(10, f2x - i * 6), y: f2y, id: 2 },
    ]);
  }
  await touch('touchEnd', []);
  const netsAfter = await run(`return JSON.stringify(studio.spec.nets)`);
  if (netsBefore !== netsAfter) {
    errors.push('netlist changed during touch drag');
  }
}

/** Exercise Height (#lift), Tilt (#tilt), Turn (#turn), Upright (#upright). */
async function heightAndTilt() {
  const netsBefore = await run(`return JSON.stringify(studio.spec.nets)`);
  // Ensure a part is picked so #bar is shown
  const barHidden = await run(`return document.querySelector('#bar').hidden`);
  if (barHidden) {
    const p = await findPartOnScreen();
    await mouse('mousePressed', p.x, p.y, 1);
    await mouse('mouseReleased', p.x, p.y);
    await wait(60);
  }
  for (const sel of ['#lift', '#tilt']) {
    const rect = await run(`
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el || !el.offsetParent) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    if (!rect) continue;
    await mouse('mousePressed', rect.x, rect.y, 1);
    for (let i = 1; i <= 10; i++) {
      const dx = sel === '#tilt' ? Math.sin(i * 0.7) * 45 : 0;
      const dy = (i <= 5 ? -1 : 1) * 18;
      await mouse('mouseMoved', Math.max(5, Math.min(curW - 5, rect.x + dx)), Math.max(5, Math.min(curH - 5, rect.y + dy)), 1);
    }
    await mouse('mouseReleased', rect.x, rect.y);
  }
  await press('#turn');
  await press('#upright');
  const netsAfter = await run(`return JSON.stringify(studio.spec.nets)`);
  if (netsBefore !== netsAfter) {
    errors.push('netlist changed during height/tilt');
  }
}

/** Make a 30 to 50 part circuit in Parts -> Examples tab, then hammer it directly with drag, style, height/tilt, undo/redo, and rapid Another/Fix. */
async function makeLargeCircuit() {
  await run(`
    const btn = document.querySelector('#make-open');
    if (document.querySelector('#make-sheet').hidden) btn.click();
  `);
  await wait(120);
  await run(`document.querySelector('[data-make-tab="examples"]')?.click();`);
  await wait(80);
  const ok = await run(`
    const body = document.querySelector('#make-body');
    const supply = document.querySelector('#make-supply');
    if (supply) {
      supply.value = [...supply.options].some(o => o.value === 'usb-5v-limited') ? 'usb-5v-limited' : supply.options[0].value;
      supply.dispatchEvent(new Event('change', { bubbles: true }));
    }
    while (body.querySelectorAll('.make-remove').length > 1) {
      body.querySelector('.make-remove').click();
    }
    const addBlock = id => body.querySelector('[data-add-block="' + id + '"]')?.click();
    addBlock('ne555-blinker');
    addBlock('led');
    addBlock('button-led');
    for (const sel of body.querySelectorAll('select[data-role="led-count"]')) {
      sel.selectedIndex = sel.options.length - 1;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    for (const sel of body.querySelectorAll('select[data-role="led-colour-all"]')) {
      sel.value = 'red';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const submit = document.querySelector('#make-submit');
    if (!submit || submit.disabled) return false;
    // Double-click Make it fast to stress rapid Make it cancellation.
    submit.click();
    submit.click();
    return true;
  `);
  if (!ok) return;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await wait(250);
    const count = await run(`return document.querySelector('#make-sheet').hidden ? studio.spec.parts.length : 0`);
    if (count >= 30) break;
  }
  const partCount = await run(`return studio.spec.parts.length`);
  if (partCount < 30 || partCount > 60) {
    errors.push(`make 30-50 parts produced ${partCount} parts`);
    return;
  }
  // Exercise dragging, far drag, style switch via Look sheet, height/tilt, and rapid Another/Fix on the 30-50 part circuit.
  await drag(30);
  await drag(25, 'far');
  await tryLookSheet();
  await heightAndTilt();
  await rapidButtonsAndWhileDragging();
}

/** Press Make it, Another one, and Fix it twice fast and while dragging. */
async function rapidButtonsAndWhileDragging() {
  const start = await findPartOnScreen();
  await mouse('mousePressed', start.x, start.y, 1);
  await mouse('mouseMoved', Math.min(curW - 10, start.x + 25), start.y + 10, 1);
  // Rapid double-click Fix it / Another one / Make it while dragging
  await run(`
    for (const sel of ['#fix', '#another', '#make-submit']) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent && !btn.disabled) {
        btn.click();
        btn.click();
      }
    }
  `);
  await mouse('mouseMoved', Math.max(10, start.x - 15), start.y - 10, 1);
  await mouse('mouseReleased', Math.max(10, start.x - 15), start.y - 10);
  // Also rapid double-click when not dragging
  await run(`
    const another = document.querySelector('#another');
    if (another && !another.hidden && !another.disabled) { another.click(); another.click(); }
    const fix = document.querySelector('#fix');
    if (fix && !fix.hidden && !fix.disabled) { fix.click(); fix.click(); }
  `);
}

/** Switch circuit in the middle of dragging / Fix it / Make it. */
async function switchMidAction() {
  const start = await findPartOnScreen();
  await mouse('mousePressed', start.x, start.y, 1);
  await mouse('mouseMoved', Math.min(curW - 10, start.x + 30), start.y, 1);
  await press('#fix');
  // Switch circuit twice fast mid-drag & mid-fix
  await choose('#spec');
  await choose('#spec');
  await mouse('mouseReleased', Math.min(curW - 10, start.x + 30), start.y);
  await wait(120);
}

/** Save current circuit and reopen it through #open. */
async function saveAndReopen() {
  const res = await run(`
    const beforeParts = studio.spec.parts.length;
    const beforeNets = JSON.stringify(studio.spec.nets);
    const more = document.querySelector('#more');
    if (document.querySelector('#extras').hidden) more.click();
    const saveBtn = document.querySelector('#save');
    saveBtn.click();
    if (saveBtn.dataset.sure) saveBtn.click();
    const json = JSON.stringify(studio.spec);
    const input = document.querySelector('#open');
    const dt = new DataTransfer();
    dt.items.add(new File([json], 'roundtrip.json', { type: 'application/json' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { beforeParts, beforeNets };
  `);
  await wait(250);
  const check = await run(`
    return {
      parts: studio.spec.parts.length,
      sameNets: JSON.stringify(studio.spec.nets) === ${JSON.stringify(res?.beforeNets ?? '')},
    };
  `);
  if (!check || check.parts !== res?.beforeParts || !check.sameNets) {
    errors.push(`save and reopen mismatch: before=${res?.beforeParts} after=${check?.parts} sameNets=${check?.sameNets}`);
  }
}

/** Open empty, broken JSON, PNG picture, and 5 MB files: each must show a plain-word error and keep the page usable. */
async function badFiles() {
  expectingFileError = true;
  try {
    const beforeJson = await run(`return JSON.stringify(studio.spec)`);
    const cases = [
      { name: 'empty.json', kind: 'empty' },
      { name: 'broken.json', kind: 'broken' },
      { name: 'picture.png', kind: 'png' },
      { name: 'huge.json', kind: '5mb' },
    ];
    for (const item of cases) {
      const msg = await run(`
        const input = document.querySelector('#open');
        let file;
        if (${JSON.stringify(item.kind)} === 'empty') {
          file = new File([''], 'empty.json', { type: 'application/json' });
        } else if (${JSON.stringify(item.kind)} === 'broken') {
          file = new File(['{"parts": ['], 'broken.json', { type: 'application/json' });
        } else if (${JSON.stringify(item.kind)} === 'png') {
          file = new File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0x0d,0x49,0x48,0x44,0x52])], 'pic.png', { type: 'image/png' });
        } else {
          file = new File([new Uint8Array(5 * 1024 * 1024).fill(65)], 'huge.json', { type: 'application/json' });
        }
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 80));
        const box = document.querySelector('#error');
        return { hidden: box.hidden, text: box.textContent || '' };
      `);
      if (!msg || msg.hidden || !msg.text.trim()) {
        errors.push(`bad file ${item.name} did not show error box`);
        return;
      }
      if (/TypeError|Cannot read|undefined is not/i.test(msg.text)) {
        errors.push(`bad file ${item.name} showed non-plain error: ${msg.text}`);
        return;
      }
    }
    // Previous circuit must still be intact, and page must stay usable even after bad-file errors.
    const stillSame = await run(`return JSON.stringify(studio.spec) === ${JSON.stringify(beforeJson)}`);
    if (!stillSame) {
      errors.push('opening bad files damaged the current circuit');
      return;
    }
    await drag(6);
    await run(`
      const input = document.querySelector('#open');
      const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(beforeJson)}], 'restore.json', { type: 'application/json' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    `);
    await wait(200);
  } finally {
    expectingFileError = false;
  }
}

/** Close a CDP tab target and wait (bounded) until Chrome has dropped it. */
async function closeTabTarget(id) {
  await send('Target.closeTarget', { targetId: id, timeoutMs: 3000 }).catch(() => {});
  for (let i = 0; i < 50; i++) {
    const gone = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).then(list => !list.some(t => t.id === id)).catch(() => true);
    if (gone) break;
    await wait(100);
  }
}

/** Open guide.html in a tab for whatever is on screen and verify it renders sheets with no error. */
async function checkGuide() {
  // Let any in-flight build settle so #guide hands over the real full build snapshot when ready.
  for (let i = 0; i < 15; i++) {
    if (await pageSettled()) break;
    await wait(150);
  }
  const handed = await run(`
    const btn = document.querySelector('#guide');
    if (btn && !btn.disabled) btn.click();
    else sessionStorage.setItem('wire-studio-guide-spec', JSON.stringify(studio.spec));
    return {
      specJson: sessionStorage.getItem('wire-studio-guide-spec') ?? JSON.stringify(studio.spec),
      builtJson: sessionStorage.getItem('wire-studio-guide-built'),
    };
  `);
  if (!handed?.specJson) return;
  await run(`window.__hammer?.pause();`).catch(() => {});
  const created = await send('Target.createTarget', { url: `${baseAddress}/guide.html`, background: false });
  const targetId = created?.targetId;
  if (!targetId) {
    await run(`window.__hammer?.resume();`).catch(() => {});
    errors.push('could not open guide tab');
    return;
  }
  let guideSocket;
  try {
    let guideTab;
    for (let i = 0; i < 20 && !guideTab; i++) {
      await wait(100);
      guideTab = await fetch(`http://127.0.0.1:${port}/json`)
        .then(r => r.json())
        .then(list => list.find(t => t.id === targetId))
        .catch(() => undefined);
    }
    if (!guideTab) {
      errors.push('guide tab missing from CDP list');
      return;
    }
    guideSocket = new WebSocket(guideTab.webSocketDebuggerUrl);
    const guideOpen = new Map();
    const guideErrors = [];
    let gid = 0;
    await new Promise((resolve, reject) => {
      guideSocket.onopen = resolve;
      guideSocket.onerror = reject;
    });
    guideSocket.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.method === 'Runtime.exceptionThrown') {
        guideErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      } else if (m.method === 'Network.responseReceived' && m.params.response?.status === 404) {
        guideErrors.push(`guide HTTP 404: ${m.params.response.url}`);
      }
      guideOpen.get(m.id)?.(m.result);
      guideOpen.delete(m.id);
    };
    const gsend = (method, params = {}, timeoutMs = 8000) =>
      new Promise(resolve => {
        const id = ++gid;
        const t = setTimeout(() => { guideOpen.delete(id); resolve(undefined); }, timeoutMs);
        guideOpen.set(id, result => { clearTimeout(t); resolve(result); });
        guideSocket.send(JSON.stringify({ id, method, params }));
      });
    const grun = async expression =>
      (await gsend('Runtime.evaluate', { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true }))?.result?.value;

    await gsend('Runtime.enable');
    await gsend('Page.enable');
    await gsend('Network.enable');
    await wait(500);
    // Hand over both spec and prebuilt snapshot (exact studio handover) into guide tab's sessionStorage, then reload via CDP Page.reload.
    await grun(`
      sessionStorage.setItem('wire-studio-guide-spec', ${JSON.stringify(handed.specJson)});
      const b = ${JSON.stringify(handed.builtJson ?? null)};
      if (b) sessionStorage.setItem('wire-studio-guide-built', b);
      else sessionStorage.removeItem('wire-studio-guide-built');
    `);
    await gsend('Page.reload', { ignoreCache: false });
    await wait(500);
    let status;
    for (let i = 0; i < 60; i++) {
      await wait(250);
      status = await grun(`
        const err = document.querySelector('#error');
        const sheets = document.querySelectorAll('#sheets .sheet').length;
        const draftSheets = document.querySelectorAll('#sheets .sheet.drafting-sheet').length;
        const ready = Boolean(!document.querySelector('#print-real-only')?.disabled);
        const empty = !document.querySelector('#empty')?.hidden;
        return { err: err && !err.hidden ? err.textContent : '', sheets, draftSheets, ready, empty };
      `);
      if (status && (status.err || (status.sheets > 0 && status.ready))) break;
    }
    if (status && status.draftSheets > 0) {
      const realOnlyOk = await grun(`
        window.print = () => {};
        const btn = document.querySelector('#print-real-only');
        if (!btn || btn.disabled) return false;
        btn.click();
        const active = document.body.classList.contains('real-size-only');
        const visibleSheets = [...document.querySelectorAll('#sheets .sheet')].filter(s => getComputedStyle(s).display !== 'none');
        const allDraft = visibleSheets.length > 0 && visibleSheets.every(s => s.classList.contains('drafting-sheet'));
        btn.click();
        return active && allDraft && !document.body.classList.contains('real-size-only');
      `);
      if (!realOnlyOk) errors.push('guide "Only the real-size sheets" button did not filter to drafting sheets');
    }
    if (guideErrors.length) errors.push(`guide threw: ${guideErrors[0]}`);
    else if (status?.err) errors.push(`guide error box: ${status.err}`);
    else if (!status || status.sheets === 0) errors.push('guide rendered 0 sheets');
  } finally {
    try { guideSocket?.close(); } catch {}
    await closeTabTarget(targetId);
    await run(`window.__hammer?.resume();`).catch(() => {});
  }
}

/** Resize the viewport from 320 to 2560 wide and back. */
async function windowSizes() {
  for (const w of [320, 744, 1280, 1920, 2560, curW]) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: curH,
      deviceScaleFactor: 1,
      mobile: w <= 430,
    });
    await run(`await new Promise(requestAnimationFrame);`);
  }
}

/** Navigate via hash changes, then go back and forward in the browser. */
async function backAndForward() {
  await run(`
    const s = document.querySelector('#spec');
    const opts = [...s.options].filter(o => !o.dataset.own);
    if (opts.length < 2) return;
    const pickOpt = idx => {
      s.value = opts[idx].value;
      s.dispatchEvent(new Event('change', { bubbles: true }));
    };
    pickOpt(0);
    await new Promise(r => setTimeout(r, 120));
    pickOpt(1);
    await new Promise(r => setTimeout(r, 120));
  `);
  await run(`history.back(); await new Promise(r => setTimeout(r, 180));`);
  await run(`history.forward(); await new Promise(r => setTimeout(r, 180));`);
  await run(`history.back(); await new Promise(r => setTimeout(r, 180));`);
}

/** Force WebGL context loss and restore, verifying recovery without errors. */
async function webglContextLoss() {
  const res = await run(`
    const canvas = document.querySelector('#view');
    const gl = canvas.getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_lose_context');
    if (!ext) return { supported: false };
    ext.loseContext();
    await new Promise(r => setTimeout(r, 180));
    const lost = studio.contextLost;
    ext.restoreContext();
    await new Promise(r => setTimeout(r, 350));
    await new Promise(requestAnimationFrame);
    return { supported: true, lost, restored: !studio.contextLost };
  `);
  if (res?.supported && (!res.lost || !res.restored)) {
    errors.push(`WebGL context recovery failed: lost=${res.lost} restored=${res.restored}`);
  }
}

/** Undo then redo must give back the exact same circuit. */
async function verifyUndoRedoRoundtrip() {
  const check = await run(`
    const undo = document.querySelector('#undo');
    const redo = document.querySelector('#redo');
    const fix = document.querySelector('#fix');
    if (!undo || undo.disabled || fix?.textContent === 'Stop') return { skipped: true };
    const before = JSON.stringify(studio.spec);
    undo.click();
    await new Promise(r => setTimeout(r, 60));
    const afterUndo = JSON.stringify(studio.spec);
    if (redo.disabled) return { ok: false, reason: 'redo stayed disabled after undo' };
    redo.click();
    await new Promise(r => setTimeout(r, 60));
    const afterRedo = JSON.stringify(studio.spec);
    return { ok: afterRedo === before, changed: afterUndo !== before };
  `);
  if (check && !check.skipped && !check.ok) {
    errors.push(check.reason ?? 'undo then redo did not give the same circuit');
  }
}

/** Quick-Add Picker centerpiece check:
 *  - From a loaded page, 2 taps (Make your own -> LED) puts an LED standing wired in under 2 s.
 *  - At 390 px: >= 12 tiles visible with no scroll; at 744 & 1456: all 16 visible with no scroll.
 *  - Real-model thumbnails rendered from meshes (never SVG/icons).
 *  - Every control >= 44 px, zero "..." ellipses, no stats line, no "Can be used now" checkbox, no "Wire it" button.
 *  - Variant chip swap + Resistor/Battery/Switch + Undo per tap. */
async function quickAddTwoTapAndLayout() {
  await run(`
    document.querySelector('#make-close')?.click();
    studio.welcome?.setOpen(false);
  `);
  await wait(80);
  // Tap 1: open Make your own (clear any prior random hammer picks so we measure a clean 2-tap LED)
  await run(`document.querySelector('#make-open')?.click();`);
  for (let i = 0; i < 40; i++) {
    const ready = await run(`return document.querySelectorAll('#make-sheet .picker-tile').length >= 16`);
    if (ready) break;
    await wait(50);
  }
  await run(`document.querySelector('#make-tray .pick-clear-btn')?.click();`);
  await wait(80);
  // Wait briefly for real-model thumbnails to finish rendering (2 per rAF)
  for (let i = 0; i < 30; i++) {
    const thumbsReady = await run(`return document.querySelectorAll('#make-sheet .tile-thumb img.ready').length >= 12`);
    if (thumbsReady) break;
    await wait(50);
  }

  const layoutCheck = await run(`
    const sheet = document.querySelector('#make-sheet');
    if (!sheet || sheet.hidden) return { ok: false, why: 'make-sheet did not open' };
    if (document.querySelector('#wire-it-submit')) return { ok: false, why: 'Wire it button must be removed' };
    if (document.querySelector('#shelf-usable-only')) return { ok: false, why: 'Can be used now checkbox must be removed' };
    if (document.querySelector('.pick-count')) return { ok: false, why: 'stats count line must be removed' };

    const body = document.querySelector('#make-body');
    const bodyRect = body.getBoundingClientRect();
    const tiles = [...sheet.querySelectorAll('.picker-tile')];
    let visibleNoScroll = 0;
    for (const tile of tiles) {
      const r = tile.getBoundingClientRect();
      if (r.top >= bodyRect.top - 2 && r.bottom <= bodyRect.bottom + 2 && r.left >= bodyRect.left - 2 && r.right <= bodyRect.right + 2) {
        visibleNoScroll++;
      }
      const nameEl = tile.querySelector('.tile-name');
      const txt = nameEl?.textContent || '';
      if (txt.includes('...') || txt.includes('…')) return { ok: false, why: 'ellipsis in tile name: ' + txt };
      if (nameEl && nameEl.scrollWidth > nameEl.clientWidth + 1) return { ok: false, why: 'clipped tile name: ' + txt };
    }

    const readyImgs = [...sheet.querySelectorAll('.tile-thumb img.ready')];
    if (readyImgs.length < 12) return { ok: false, why: 'only ' + readyImgs.length + ' real model thumbnails rendered' };
    if (!readyImgs.every(img => img.src.startsWith('data:image/png;base64,'))) {
      return { ok: false, why: 'thumbnail src is not a real rendered PNG' };
    }

    // Check every visible interactive control in #make-sheet is >= 44 px
    const controls = [...sheet.querySelectorAll('button, input, select')].filter(el => el.offsetParent !== null && !el.hidden);
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if (r.width < 43.5 || r.height < 43.5) {
        return { ok: false, why: 'control under 44px: ' + (el.id || el.className) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) };
      }
    }

    // Desktop search autofocus
    const desktopFocused = window.innerWidth > 700 ? document.activeElement?.id === 'pick-search' : true;
    const minVisible = window.innerWidth <= 700 ? 12 : 16;
    if (visibleNoScroll < minVisible) {
      return { ok: false, why: 'only ' + visibleNoScroll + ' tiles visible without scroll (need ' + minVisible + ' at ' + window.innerWidth + 'x' + window.innerHeight + ')' };
    }
    if (!desktopFocused) {
      return { ok: false, why: 'search input was not focused on desktop (active=' + (document.activeElement?.tagName || 'none') + '#' + (document.activeElement?.id || '') + ' w=' + window.innerWidth + ')' };
    }
    return { ok: true, visibleNoScroll, readyImgs: readyImgs.length };
  `);
  if (!layoutCheck?.ok) {
    errors.push(`quick-add layout check failed: ${layoutCheck?.why}`);
    return;
  }

  // Tap 2: tap LED tile and time until LED is standing wired with 0 faults (< 2000 ms)
  const tapStart = Date.now();
  await run(`document.querySelector('.picker-tile[data-pick-family="led"] .tile-add')?.click();`);
  let wiredMs = -1;
  while (Date.now() - tapStart < 4000) {
    const done = await run(`
      return !studio.checking && studio.spec.parts.some(p => p.type.startsWith('kc-led-')) && studio.last.faults.length === 0;
    `);
    if (done) {
      wiredMs = Date.now() - tapStart;
      break;
    }
    await wait(30);
  }
  if (wiredMs < 0) {
    const diag = await run(`return { checking: studio.checking, parts: studio.spec.parts.map(p => p.type), faults: studio.last.faults.map(f => f.text), err: document.querySelector('#make-sheet .make-error')?.textContent || '' };`);
    errors.push('2-tap LED did not stand wired cleanly within 4 s: ' + JSON.stringify(diag));
    return;
  }
  if (wiredMs > 2000) {
    errors.push(`2-tap LED took ${wiredMs} ms (> 2000 ms budget)`);
  }

  // Verify count badge, >= 44px minus button, bottom tray, variant drawer + swap to Green LED
  const afterTapCheck = await run(`
    const sheet = document.querySelector('#make-sheet');
    const badge = sheet.querySelector('.picker-tile[data-pick-family="led"] .tile-count')?.textContent;
    const minus = sheet.querySelector('.picker-tile[data-pick-family="led"] .tile-minus');
    const trayChip = sheet.querySelector('#make-tray .tray-chip');
    const drawer = sheet.querySelector('.variant-drawer[data-variant-family="led"]');
    if (badge !== '1') return { ok: false, why: 'LED badge expected 1, got ' + badge };
    if (!minus) return { ok: false, why: 'LED minus button missing' };
    const mr = minus.getBoundingClientRect();
    if (mr.width < 43.5 || mr.height < 43.5) return { ok: false, why: 'tile minus under 44px: ' + Math.round(mr.width) + 'x' + Math.round(mr.height) };
    if (!trayChip) return { ok: false, why: 'bottom tray chip missing' };
    if (!drawer) return { ok: false, why: 'LED variant drawer did not slide out' };
    return { ok: true };
  `);
  if (!afterTapCheck?.ok) {
    errors.push(`quick-add after-tap check failed: ${afterTapCheck?.why}`);
    return;
  }

  // Tap Green variant chip and verify green LED arrives
  await run(`document.querySelector('.variant-chip[data-variant-part="kc-led-d5-0mm-green"]')?.click();`);
  for (let i = 0; i < 40; i++) {
    await wait(50);
    if (await run(`return !studio.checking && studio.spec.parts.some(p => p.type === 'kc-led-d5-0mm-green')`)) break;
  }
  const hasGreen = await run(`return studio.spec.parts.some(p => p.type === 'kc-led-d5-0mm-green')`);
  if (!hasGreen) errors.push('LED variant chip did not swap to kc-led-d5-0mm-green');

  // Add Slide switch and verify Undo works per tap
  const beforeSwitch = await run(`return JSON.stringify(studio.spec)`);
  await run(`document.querySelector('.picker-tile[data-pick-family="slide-switch"] .tile-add')?.click();`);
  let addedSwitch = false;
  for (let i = 0; i < 80; i++) {
    await wait(50);
    if (await run(`return !studio.checking && studio.spec.parts.some(p => p.type === 'kc-sw-slide-ck-os102011')`)) {
      addedSwitch = true;
      break;
    }
  }
  if (!addedSwitch) {
    const errText = await run(`return document.querySelector('#make-sheet .make-error')?.textContent || ''`);
    errors.push(`Slide switch did not arrive after quick-add tap (err="${errText}")`);
  } else {
    await run(`document.querySelector('#undo')?.click();`);
    for (let i = 0; i < 30; i++) {
      await wait(40);
      if (await run(`return !studio.spec.parts.some(p => p.type === 'kc-sw-slide-ck-os102011')`)) break;
    }
    const afterUndo = await run(`return JSON.stringify(studio.spec)`);
    if (afterUndo !== beforeSwitch) {
      errors.push(`Undo after quick-add tap did not restore previous circuit (before=${JSON.parse(beforeSwitch).parts.length}p after=${JSON.parse(afterUndo).parts.length}p)`);
    }
  }
  await run(`document.querySelector('#make-tray .pick-clear-btn')?.click(); document.querySelector('#make-close')?.click();`);
}

/** Exercise search synonyms ("pot", "knob", "dial" -> Knob), Enter adds first, all 9 kind chips, More (model-only), and phone drag handle. */
async function quickAddSearchKindsAndMore() {
  await run(`
    if (document.querySelector('#make-sheet').hidden) document.querySelector('#make-open')?.click();
  `);
  await wait(120);

  const searchCheck = await run(`
    const search = document.querySelector('#pick-search');
    if (!search) return { ok: false, why: 'missing #pick-search' };
    for (const q of ['pot', 'knob', 'dial']) {
      search.value = q;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 20));
      const first = document.querySelector('#make-sheet .picker-tile');
      if (!first || first.dataset.pickFamily !== 'knob') {
        return { ok: false, why: 'search "' + q + '" first tile was ' + (first?.dataset.pickFamily || 'none') };
      }
    }
    // Enter adds the first tile
    search.value = '555';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await new Promise(r => setTimeout(r, 30));
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));

    // Check all 9 kind chips + More
    const expectedKinds = ['lights', 'switches', 'sound', 'sensors', 'brains', 'power', 'motors', 'chips', 'passive'];
    for (const kid of expectedKinds) {
      const chip = document.querySelector('[data-kind-chip="' + kid + '"]');
      if (!chip) return { ok: false, why: 'missing kind chip ' + kid };
      chip.click();
      await new Promise(r => setTimeout(r, 20));
      const count = document.querySelectorAll('#make-sheet .picker-tile').length;
      if (count < 3 || count > 12) return { ok: false, why: 'kind ' + kid + ' rendered ' + count + ' tiles' };
    }
    const moreChip = document.querySelector('[data-kind-chip="more"]');
    if (!moreChip) return { ok: false, why: 'missing More chip' };
    moreChip.click();
    await new Promise(r => setTimeout(r, 40));
    const moreNote = document.querySelector('.more-note')?.textContent || '';
    if (!/model only/i.test(moreNote)) return { ok: false, why: 'More view missing Model only label' };
    document.querySelector('[data-model-only-part]')?.click();
    await new Promise(r => setTimeout(r, 40));
    document.querySelector('[data-kind-chip="usual"]')?.click();
    await new Promise(r => setTimeout(r, 20));
    document.querySelector('.pick-clear-btn')?.click();
    return { ok: true };
  `);
  if (!searchCheck?.ok) errors.push(`quick-add search/kinds check failed: ${searchCheck?.why}`);

  // Phone sheet drag-handle toggle
  if (curW <= 700) {
    const dragOk = await run(`
      const handle = document.querySelector('#make-drag-handle');
      const sheet = document.querySelector('#make-sheet');
      if (!handle || !handle.offsetParent) return false;
      handle.click();
      const tall = sheet.classList.contains('sheet-tall');
      handle.click();
      const half = !sheet.classList.contains('sheet-tall');
      return tall && half;
    `);
    if (!dragOk) errors.push('phone sheet drag handle did not toggle half/tall height');
  }
  await run(`document.querySelector('#make-close')?.click();`);
}

/** Verify Parts button opens the same quick-add picker in Add mode and 1 tap adds a part to the existing circuit with Undo. */
async function partsButtonOneTapAdd() {
  await run(`
    const s = document.querySelector('#spec');
    const opt = [...s.options].find(o => o.value === 'light-theremin-3d') || [...s.options].find(o => o.value === '555-blink-3d');
    if (opt) { s.value = opt.value; s.dispatchEvent(new Event('change', { bubbles: true })); }
  `);
  for (let i = 0; i < 40; i++) {
    await wait(60);
    if (await run(`return studio.spec && !studio.checking && studio.spec.parts.length <= 16 && studio.spec.parts.some(p => p.type === 'ne555')`)) break;
  }
  const beforeCount = await run(`return studio.spec.parts.length`);
  await run(`document.querySelector('#parts-open')?.click();`);
  await wait(120);
  const modeOk = await run(`return document.querySelector('#make-sheet')?.dataset.pickerMode === 'add' && document.querySelectorAll('#make-sheet .picker-tile').length >= 16`);
  if (!modeOk) {
    errors.push('Parts button did not open unified picker in add mode');
    return;
  }
  // 1 tap adds an LED to the existing circuit
  await run(`document.querySelector('.picker-tile[data-pick-family="led"] .tile-add')?.click();`);
  for (let i = 0; i < 40; i++) {
    await wait(60);
    if (await run(`return studio.spec.parts.length > ${beforeCount}`)) break;
  }
  const afterCount = await run(`return studio.spec.parts.length`);
  if (afterCount <= beforeCount) {
    errors.push(`Parts button 1-tap add did not add part to circuit (${afterCount} vs ${beforeCount})`);
  } else {
    await run(`document.querySelector('#undo')?.click();`);
    await wait(140);
    const afterUndo = await run(`return studio.spec.parts.length`);
    if (afterUndo !== beforeCount) {
      errors.push(`Undo after Parts 1-tap add did not restore count (${afterUndo} vs ${beforeCount})`);
    }
  }
  await run(`document.querySelector('#make-close')?.click();`);
}

/** Open a ready kinetic circuit, press Play, verify motion, tweak speed knob if present, and Stop back to Build. */
async function kineticPlayAndStop() {
  const chosen = pick(['ferris-wheel-3d', 'oil-rig-3d', 'helicopter-3d', 'servo-gate-3d', 'carousel-3d', 'flapping-bird-3d', 'radar-3d', 'rocket-pad-3d']);
  const loaded = await run(`
    studio.welcome?.setOpen(false);
    const s = document.querySelector('#spec');
    const opt = [...s.options].find(o => o.value === ${JSON.stringify(chosen)});
    if (!opt) return false;
    s.value = opt.value;
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  `);
  if (!loaded) {
    errors.push(`ready kinetic circuit ${chosen} missing from menu`);
    return;
  }
  for (let i = 0; i < 40; i++) {
    await wait(100);
    const hasK = await run(`return Boolean(studio.last?.kinetic && !document.querySelector('#play')?.hidden)`);
    if (hasK) break;
  }
  await run(`document.querySelector('#play')?.click();`);
  await wait(450);
  const playing = await run(`return Boolean(studio.play?.isActive)`);
  if (!playing) {
    errors.push(`Play mode did not activate on ${chosen}`);
    return;
  }
  await run(`
    const r = document.querySelector('#play-speed');
    if (r?.offsetParent) {
      r.value = String(Math.floor(${random()} * 101));
      r.dispatchEvent(new Event('input', { bubbles: true }));
    }
  `);
  await wait(150);
  await run(`studio.play?.stopImmediately();`);
  await wait(100);
  const stopped = await run(`return !studio.play?.isActive`);
  if (!stopped) {
    errors.push(`Stop did not return to Build on ${chosen}`);
  }
}

/** Drag a part while a kinetic sculpture is actively turning in Play mode. */
async function dragWhileTurning() {
  const chosen = pick(['ferris-wheel-3d', 'oil-rig-3d', 'helicopter-3d', 'servo-gate-3d', 'carousel-3d', 'flapping-bird-3d', 'radar-3d', 'rocket-pad-3d']);
  await run(`
    studio.welcome?.setOpen(false);
    const s = document.querySelector('#spec');
    const opt = [...s.options].find(o => o.value === ${JSON.stringify(chosen)});
    if (opt) { s.value = opt.value; s.dispatchEvent(new Event('change', { bubbles: true })); }
  `);
  for (let i = 0; i < 40; i++) {
    await wait(100);
    if (await run(`return Boolean(studio.last?.kinetic && !document.querySelector('#play')?.hidden)`)) break;
  }
  await run(`const b = document.querySelector('#play'); if (b && !b.hidden && !studio.play?.isActive) b.click();`);
  await wait(250);
  await drag(15);
  await wait(150);
  await run(`studio.play?.stopImmediately();`);
  await wait(100);
}

/** Open Make your own -> Things that move -> Ferris wheel, pick a seat LED colour, and verify lit seats load. */
async function ferrisSeatLights() {
  const color = pick(['warm-white', 'white', 'yellow', 'orange', 'red', 'green', 'blue']);
  const ok = await run(`
    studio.welcome?.setOpen(false);
    if (document.querySelector('#make-sheet').hidden) document.querySelector('#make-open')?.click();
    await new Promise(r => setTimeout(r, 80));
    document.querySelector('[data-make-tab="moving"]')?.click();
    await new Promise(r => setTimeout(r, 80));
    document.querySelector('[data-kinetic-kind="ferris-wheel"]')?.click();
    await new Promise(r => setTimeout(r, 60));
    const sel = document.querySelector('[data-role="kinetic-seat-led-color"]');
    if (!sel) return 'missing-select';
    sel.value = ${JSON.stringify(color)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 60));
    const lenSel = document.querySelector('[data-role="kinetic-seat-filament-length"]');
    if (lenSel && lenSel.options.length > 1) {
      lenSel.selectedIndex = lenSel.options.length - 1;
      lenSel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));
    }
    for (let w = 0; w < 30; w++) {
      const b = document.querySelector('#make-kinetic-submit');
      if (b && !b.disabled) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const btn = document.querySelector('#make-kinetic-submit');
    if (!btn || btn.disabled) return 'missing-submit';
    btn.click();
    return 'ok';
  `);
  if (ok !== 'ok') {
    errors.push(`ferris seat lights deed failed: ${ok}`);
    return;
  }
  for (let i = 0; i < 40; i++) {
    await wait(120);
    if (await run(`return Boolean(studio.last?.kinetic?.kind === 'ferris-wheel' && document.querySelector('#make-sheet').hidden)`)) break;
  }
  const actual = await run(`return studio.spec?.kinetic?.seatLedColor ?? ''`);
  if (actual !== color) {
    errors.push(`ferris seat lights color did not apply: wanted ${color}, got ${actual}`);
  }
}

/** Open Make your own -> Things that move and generate any of the 8 kinetic sculptures (toggling size/drive selects). */
async function makeThingsThatMove() {
  const kind = pick(['ferris-wheel', 'oil-rig', 'helicopter', 'servo-gate', 'carousel', 'flapping-bird', 'radar', 'rocket-pad']);
  const ok = await run(`
    studio.welcome?.setOpen(false);
    if (document.querySelector('#make-sheet').hidden) document.querySelector('#make-open')?.click();
    await new Promise(r => setTimeout(r, 80));
    document.querySelector('[data-make-tab="moving"]')?.click();
    await new Promise(r => setTimeout(r, 80));
    const tab = document.querySelector(${JSON.stringify(`[data-kinetic-kind="${kind}"]`)});
    tab?.click();
    await new Promise(r => setTimeout(r, 60));
    // Exercise size/drive select controls on radar & rocket-pad tabs
    const selects = [...document.querySelectorAll('.make-kinetic-card select')];
    for (const sel of selects) {
      if (sel.options.length > 1) {
        sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 30));
      }
    }
    for (let w = 0; w < 30; w++) {
      const b = document.querySelector('#make-kinetic-submit');
      if (b && !b.disabled) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const btn = document.querySelector('#make-kinetic-submit');
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  `);
  if (!ok) {
    errors.push(`Parts -> Moving missing #make-kinetic-submit for ${kind}`);
    return;
  }
  for (let i = 0; i < 40; i++) {
    await wait(120);
    if (await run(`return Boolean(studio.last?.kinetic && document.querySelector('#make-sheet').hidden)`)) break;
  }
  const hasKinetic = await run(`return Boolean(studio.last?.kinetic)`);
  if (!hasKinetic) {
    errors.push(`Things that move (${kind}) did not load a kinetic sculpture`);
  }
}

/** Open Welcome via brand, click a verified gallery tile, and verify Make your own button on Welcome. */
async function welcomeAndGallery() {
  await run(`document.querySelector('#brand')?.click();`);
  await wait(120);
  const welcomeOpen = await run(`return Boolean(studio.welcome?.isOpen)`);
  if (!welcomeOpen) {
    errors.push('clicking #brand did not open Welcome view');
    return;
  }
  const galleryCheck = await run(`
    const headings = [...document.querySelectorAll('#welcome-gallery .gallery-group-heading')].map(h => h.textContent?.trim());
    const facts = [...document.querySelectorAll('#welcome-gallery .gallery-tile-facts')].map(el => el.textContent?.trim());
    const more = document.querySelector('#welcome-more');
    const wasClosed = Boolean(more && !more.open);
    if (more) more.open = true;
    const draw = document.querySelector('#welcome-draw');
    const edit = document.querySelector('#welcome-edit');
    const open = document.querySelector('#welcome-open');
    const ok = Boolean(draw && draw.getAttribute('href')?.includes('draw.html') && edit && open);
    if (more) more.open = false;
    // A tile whose picture is stretched pushes its title and facts out of view.
    const stretched = [...document.querySelectorAll('#welcome-gallery .gallery-tile img')].filter(img => Math.abs(img.clientWidth / img.clientHeight - 1.6) > 0.05).length;
    return { stretched, headings, factCount: facts.filter(Boolean).length, tileCount: document.querySelectorAll('.gallery-tile').length, wasClosed, moreOk: ok };
  `);
  if (!galleryCheck || galleryCheck.headings.join('|') !== 'Build for your desk|Showpieces') {
    errors.push(`Welcome gallery headings wrong: ${JSON.stringify(galleryCheck?.headings)}`);
  }
  if (!galleryCheck || galleryCheck.factCount !== galleryCheck.tileCount || galleryCheck.tileCount < 20) {
    errors.push(`Welcome gallery missing facts: ${JSON.stringify(galleryCheck)}`);
  }
  if (galleryCheck?.stretched !== 0) {
    errors.push(`Welcome gallery has ${galleryCheck?.stretched} stretched pictures`);
  }
  if (!galleryCheck?.wasClosed || !galleryCheck?.moreOk) {
    errors.push(`Welcome More disclosure broken: ${JSON.stringify(galleryCheck)}`);
  }
  await press('.gallery-tile');
  await wait(350);
  await run(`document.querySelector('#brand')?.click();`);
  await wait(80);
  await press('#welcome-make');
  await wait(100);
  await run(`document.querySelector('#make-close')?.click();`);
  // Let an in-flight build finish before the next deed opens another tab; a page still busy then stalls for ~8 s.
  for (let i = 0; i < 60; i++) {
    if (await pageSettled()) break;
    await wait(100);
  }
}

/** Open draw.html (Paper to Brass) in a tab, exercise every new control (presets, pen/points/light/mirror, flat/double/spin, turn/height, turns/play, brace, undo/redo, 1:1 print), and verify zero errors or NaN. */
async function checkPaperToBrass() {
  await run(`window.__hammer?.pause();`).catch(() => {});
  const created = await send('Target.createTarget', { url: `${address}/draw.html`, background: false });
  const targetId = created?.targetId;
  if (!targetId) {
    await run(`window.__hammer?.resume();`).catch(() => {});
    errors.push('could not open draw.html tab');
    return;
  }
  let drawSocket;
  try {
    let drawTab;
    for (let i = 0; i < 20 && !drawTab; i++) {
      await wait(100);
      drawTab = await fetch(`http://127.0.0.1:${port}/json`)
        .then(r => r.json())
        .then(list => list.find(t => t.id === targetId))
        .catch(() => undefined);
    }
    if (!drawTab) {
      errors.push('draw.html tab missing from CDP list');
      return;
    }
    drawSocket = new WebSocket(drawTab.webSocketDebuggerUrl);
    const drawOpen = new Map();
    const drawErrors = [];
    let did = 0;
    await new Promise((resolve, reject) => {
      drawSocket.onopen = resolve;
      drawSocket.onerror = reject;
    });
    drawSocket.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.method === 'Runtime.exceptionThrown') {
        drawErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      }
      drawOpen.get(m.id)?.(m.result);
      drawOpen.delete(m.id);
    };
    const dsend = (method, params = {}, timeoutMs = 10_000) =>
      new Promise(resolve => {
        const id = ++did;
        const t = setTimeout(() => { drawOpen.delete(id); resolve(undefined); }, timeoutMs);
        drawOpen.set(id, result => { clearTimeout(t); resolve(result); });
        drawSocket.send(JSON.stringify({ id, method, params }));
      });
    const drun = async expression =>
      (await dsend('Runtime.evaluate', { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true }))?.result?.value;

    await dsend('Runtime.enable');
    await dsend('Page.enable');
    await dsend('Emulation.setDeviceMetricsOverride', {
      width: curW,
      height: curH,
      deviceScaleFactor: 1,
      mobile: curW <= 430,
    });

    let loaded = false;
    for (let i = 0; i < 40 && !loaded; i++) {
      await wait(150);
      loaded = Boolean(await drun(`return Boolean(window.drawStudio?.assembled?.segments?.length)`));
    }
    if (!loaded) {
      errors.push('draw.html did not initialize within 6s');
      return;
    }

    const report = await drun(`
      const ds = window.drawStudio;
      const errEl = document.querySelector('#error');
      const checkErr = () => (errEl && !errEl.hidden && errEl.textContent.trim()) ? errEl.textContent.trim() : '';

      const isElVisible = el => {
        if (!el || el.hidden) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      };
      const countVisibleControls = () =>
        [...document.querySelectorAll('button, a, select, input, label.btn')].filter(el => {
          if (el.tagName === 'INPUT' && el.type === 'file') return false;
          return isElVisible(el);
        }).length;
      const visibleDomWords = () => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const parts = [];
        let node;
        while ((node = walker.nextNode())) {
          const text = node.textContent.trim();
          if (!text) continue;
          const parent = node.parentElement;
          if (!parent || parent.closest('script, style, #print-sheets')) continue;
          if (isElVisible(parent)) parts.push(text);
        }
        return parts.join(' ').split(/\\s+/).filter(Boolean);
      };

      // 1. FIRST SIGHT: <= 5 visible controls, < 15 visible DOM words, zero scroll on phone.
      const firstControls = countVisibleControls();
      const firstWords = visibleDomWords();
      if (firstControls > 5) return 'first sight had ' + firstControls + ' visible controls (> 5)';
      if (firstWords.length >= 15) return 'first sight had ' + firstWords.length + ' words (>= 15): ' + firstWords.join(' ');
      if (window.innerWidth <= 430) {
        if (document.documentElement.scrollHeight > window.innerHeight + 1) return 'phone first sight scrolls vertically';
        if (document.documentElement.scrollWidth > window.innerWidth + 1) return 'phone first sight scrolls horizontally';
      }

      // Wait briefly for real LED filament STEP meshes to finish loading.
      for (let i = 0; i < 30 && ds.loadedFilamentLengths.length < 5; i++) {
        await new Promise(r => setTimeout(r, 80));
      }
      const expectedLengths = [18.5, 26, 38, 40, 68];
      if (JSON.stringify(ds.loadedFilamentLengths) !== JSON.stringify(expectedLengths)) {
        return 'expected real filament lengths ' + expectedLengths.join(',') + ', got ' + ds.loadedFilamentLengths.join(',');
      }

      // 2. Drag a corner of the rocket on first sight -> 3D brass reshapes live.
      const beforeRocket = JSON.stringify(ds.assembled.segments);
      if (!ds.paper.dragCornerMm(0, 4, [44, 0])) return 'could not drag rocket corner on first sight';
      if (JSON.stringify(ds.assembled.segments) === beforeRocket) return 'dragging rocket corner did not reshape brass';

      // 3. Start my own -> empty paper -> unified pen (tap-tap-tap + freehand) -> 3 live previews == built.
      ds.loadPreset('rocket', false, true);
      await new Promise(r => setTimeout(r, 40));
      document.querySelector('#start-own').click();
      await new Promise(r => setTimeout(r, 40));
      if (ds.doc.pieces[0].paths.length !== 0) return 'Start my own did not clear paper';
      if (countVisibleControls() > 5) return 'empty paper had > 5 controls: ' + countVisibleControls();

      // Tap-tap-tap corners using the single unified pen (no Points button needed!).
      ds.paper.tapCornerMm([60, 0]);
      ds.paper.tapCornerMm([78, 35]);
      ds.paper.tapCornerMm([60, 72]);
      document.querySelector('#points-done').click();
      await new Promise(r => setTimeout(r, 50));

      if (document.querySelector('#preview-picker').hidden) return 'three live previews did not appear after stroke';
      if (countVisibleControls() > 5) return 'three previews screen had > 5 controls: ' + countVisibleControls();
      const previewWords = visibleDomWords().join(' ');
      if (/\\b(raise|depth|sides)\\b/i.test(previewWords)) return 'jargon shown on preview screen: ' + previewWords;
      if (ds.previews.length !== 3) return 'expected 3 previews, got ' + ds.previews.length;

      // Verify tapping a preview produces the exact geometry shown in the preview.
      const flatPreviewSegs = JSON.stringify(ds.previews.find(p => p.id === 'flat').raised.segments);
      document.querySelector('#preview-flat').click();
      await new Promise(r => setTimeout(r, 60));
      ds.setRaiseProgress(ds.selectedPieceId, 1);
      const builtFlatSegs = JSON.stringify(ds.assembled.pieces[0].segments);
      if (builtFlatSegs !== flatPreviewSegs) return 'Flat preview did not equal built geometry';

      // 4. Tap piece in 3D -> on-piece handles, Turn 90 + Lay flat (quaternion roll!) lays flat cleanly.
      ds.pickPiece(ds.selectedPieceId);
      await new Promise(r => setTimeout(r, 40));
      if (document.querySelector('#piece-handles').hidden) return 'on-piece handles did not appear on piece tap';
      document.querySelector('#handle-turn').click();
      document.querySelector('#handle-flat').click();
      await new Promise(r => setTimeout(r, 40));
      const flatBox = ds.assembled.pieces[0].box;
      if (flatBox[5] - flatBox[4] > 0.2) return 'Lay flat after Turn left piece standing (zSpan=' + (flatBox[5] - flatBox[4]).toFixed(2) + ')';
      document.querySelector('#handle-flat').click(); // Stand back up
      await new Promise(r => setTimeout(r, 40));

      // Switch to Spun via Make 3D handle -> verify spin preview == built, then test sides & lift handles.
      document.querySelector('#handle-size').click();
      await new Promise(r => setTimeout(r, 40));
      const spinPreviewSegs = JSON.stringify(ds.previews.find(p => p.id === 'spin').raised.segments);
      document.querySelector('#preview-spin').click();
      await new Promise(r => setTimeout(r, 60));
      ds.setRaiseProgress(ds.selectedPieceId, 1);
      if (JSON.stringify(ds.assembled.pieces[0].segments) !== spinPreviewSegs) return 'Spun preview did not equal built geometry';

      ds.pickPiece(ds.selectedPieceId);
      document.querySelector('#handle-size').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      document.querySelector('#handle-lift').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      await new Promise(r => setTimeout(r, 40));

      // Verify <= 5 visible controls even with on-piece handles open!
      if (countVisibleControls() > 5) return 'piece-handles screen had > 5 controls: ' + countVisibleControls();
      document.querySelector('#points-done').click();
      await new Promise(r => setTimeout(r, 30));

      // 5. Add light (real STEP filament) and Make it turn (calm notice line).
      if (window.innerWidth <= 430) ds.setPhoneCard('paper');
      document.querySelector('#add-light').click();
      ds.paper.previewStrokeMm([[60, 10], [60, 48]], 'light');
      ds.paper.commitPreviewStroke();
      await new Promise(r => setTimeout(r, 50));
      if (ds.circuit.lightCount < 1) return 'Add light did not add a light stick';
      if (document.querySelector('#notice').hidden) return 'Add light did not show calm result line';

      if (window.innerWidth <= 430) ds.setPhoneCard('view');
      document.querySelector('#make-turn').click();
      ds.pickPiece(ds.selectedPieceId);
      await new Promise(r => setTimeout(r, 80));
      if (!ds.playActive) return 'Make it turn did not start turning';

      // 6. Auto-brace on weak tall piece -> adds brace automatically, Undo removes it.
      ds.loadBlank();
      ds.paper.tapCornerMm([10, 0]);
      ds.paper.tapCornerMm([42, 0]);
      ds.paper.tapCornerMm([42, 130]);
      ds.paper.tapCornerMm([10, 130]);
      ds.paper.tapCornerMm([10, 0]);
      await new Promise(r => setTimeout(r, 50));
      document.querySelector('#preview-double').click();
      await new Promise(r => setTimeout(r, 80));
      if (ds.doc.braces.length < 1) return 'weak tall tower was not auto-braced';
      if (window.innerWidth <= 430) ds.setPhoneCard('paper');
      document.querySelector('#undo').click();
      await new Promise(r => setTimeout(r, 40));
      if (ds.doc.braces.length !== 0) return 'Undo did not remove auto-brace';

      // 7. More sheet: every old ability reachable within 2 taps (Examples, Wood, Mirror, Eraser, Redo, Save, Open, Print 1:1).
      document.querySelector('#more-btn').click();
      await new Promise(r => setTimeout(r, 40));
      if (document.querySelector('#more-sheet').hidden) return 'More sheet did not open';
      for (const sel of [
        '#more-sheet button[data-example="rocket"]',
        '#more-sheet button[data-example="airplane"]',
        '#more-sheet button[data-example="light-cube"]',
        '#more-change-shape',
        '#more-mirror',
        '#more-eraser',
        '#more-redo',
        '#more-rooms button[data-room-choice="walnut"]',
        '#more-rooms button[data-room-choice="gallery"]',
        '#save-file',
        'label[for="open-file"]',
        '#print-sheets-btn',
      ]) {
        if (!isElVisible(document.querySelector(sel))) return 'More sheet missing visible control: ' + sel;
      }

      // Open Airplane via More -> pure brass (0 dark gnd segments), spinning propeller.
      document.querySelector('#more-sheet button[data-example="airplane"]').click();
      await new Promise(r => setTimeout(r, 80));
      for (const [, pol] of ds.circuit.polarityBySegmentId) {
        if (pol !== 'brass') return 'Airplane had non-brass segment polarity: ' + pol;
      }
      if (!ds.playActive) return 'Airplane propeller did not spin';

      // Open Light cube via More -> 0 extra wires, 4 real 38 mm lights.
      document.querySelector('#more-btn').click();
      document.querySelector('#more-sheet button[data-example="light-cube"]').click();
      await new Promise(r => setTimeout(r, 80));
      if (ds.circuit.extraWiresNeeded !== 0) return 'Light cube expected 0 extra wires, got ' + ds.circuit.extraWiresNeeded;

      // Phone card switch & zero scroll check
      if (window.innerWidth <= 430) {
        ds.setPhoneCard('paper');
        await new Promise(r => setTimeout(r, 40));
        document.querySelector('#phone-to-view').click();
        await new Promise(r => setTimeout(r, 40));
        if (ds.phoneCard !== 'view') return 'Phone thumbnail did not switch to 3D view';
        if (document.documentElement.scrollHeight > window.innerHeight + 1) return 'phone 3D card scrolls vertically';
        document.querySelector('#phone-to-paper').click();
        await new Promise(r => setTimeout(r, 40));
        if (ds.phoneCard !== 'paper') return 'Phone thumbnail did not switch back to paper';
      }

      // Print 1:1 check
      const sheets = ds.renderPrint();
      if (sheets < 1) return 'draw.html print rendered 0 sheets';
      if (!document.querySelector('#print-sheets').innerHTML.includes('100 mm')) return 'draw.html print missing 100 mm check line';
      const creditsLink = document.querySelector('#draw-credits');
      if (!creditsLink) return 'draw.html missing #draw-credits link';
      const licResp = await fetch(creditsLink.href);
      if (!licResp.ok) return 'draw.html credits link returned ' + licResp.status;
      const sourceLink = document.querySelector('#draw-source');
      if (!sourceLink || sourceLink.href !== 'https://github.com/williavs/ohmigami') return 'draw.html missing #draw-source link';

      return checkErr();
    `);

    if (drawErrors.length) errors.push(`draw.html threw: ${drawErrors[0]}`);
    else if (report) errors.push(`draw.html check failed: ${report}`);
  } finally {
    try { drawSocket?.close(); } catch {}
    await closeTabTarget(targetId);
    await run(`window.__hammer?.resume();`).catch(() => {});
  }
}

async function toggleHeaderPinsDeed() {
  const ready = await run(`
    const sel = document.querySelector('#spec');
    const hasCleanBoard =
      [...studio.spec.parts].some(p => studio.metas[p.type]?.exit_style === 'vertical') &&
      (studio.last?.faults?.length ?? 0) === 0;
    if (sel && !hasCleanBoard) {
      const opt = [...sel.options].find(o => o.value === 'pico-triple-blink-3d');
      if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    return true;
  `);
  if (!ready) return;
  await wait(700);
  const before = await run(`
    const board = studio.spec.parts.find(p => studio.metas[p.type]?.exit_style === 'vertical');
    if (!board) return null;
    studio.pickPart(board.id);
    const detailsBtn = document.querySelector('#details');
    if (document.querySelector('#sheet').hidden && detailsBtn) detailsBtn.click();
    const cb = document.querySelector('#part-header-pins');
    if (!cb) return { missing: true, id: board.id };
    const wasChecked = cb.checked;
    cb.checked = !wasChecked;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    return { id: board.id, wasChecked, nowChecked: cb.checked };
  `);
  if (!before) return;
  if (before.missing) {
    errors.push(`header pins switch missing on bare board ${before.id}`);
    return;
  }
  for (let w = 0; w < 50; w++) {
    await wait(120);
    const done = await run(`const p = studio.spec.parts.find(x => x.id === ${JSON.stringify(before.id)}); return Boolean(p) && Boolean(p.header_pins) === ${JSON.stringify(before.nowChecked)} && !studio.checking;`);
    if (done) break;
  }
  const afterToggle = await run(`
    const p = studio.spec.parts.find(x => x.id === ${JSON.stringify(before.id)});
    return { flag: Boolean(p?.header_pins), checking: studio.checking, nets: studio.last?.nets?.length ?? 0, open: (studio.last?.faults ?? []).filter(f => f.kind === 'open' || f.kind === 'unknown').length };
  `);
  if (!afterToggle || afterToggle.flag !== before.nowChecked || (!afterToggle.checking && afterToggle.open > 0)) {
    errors.push(`header pins toggle failed: ${JSON.stringify({ before, afterToggle })}`);
    return;
  }
  // Undo must restore the prior header_pins state cleanly.
  await press('#undo');
  for (let w = 0; w < 40; w++) {
    await wait(120);
    const done = await run(`const p = studio.spec.parts.find(x => x.id === ${JSON.stringify(before.id)}); return Boolean(p) && Boolean(p.header_pins) === ${JSON.stringify(before.wasChecked)} && !studio.checking;`);
    if (done) break;
  }
  const afterUndo = await run(`
    const p = studio.spec.parts.find(x => x.id === ${JSON.stringify(before.id)});
    const closeBtn = document.querySelector('#sheet-close');
    if (closeBtn && !document.querySelector('#sheet').hidden) closeBtn.click();
    return { flag: Boolean(p?.header_pins) };
  `);
  if (!afterUndo || afterUndo.flag !== before.wasChecked) {
    errors.push(`header pins undo did not restore prior state: ${JSON.stringify({ before, afterUndo })}`);
  }
}

/** Exercise the unified Power source control in Details: switch to bare 18650, verify danger + "Add a protection board", click it, then Undo. */
async function detailsPowerControlDeed() {
  await run(`
    studio.welcome?.setOpen(false);
    const sel = document.querySelector('#spec');
    const opt = [...sel.options].find(o => o.value === 'light-theremin-3d');
    if (opt && sel.value !== 'light-theremin-3d') {
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  `);
  for (let w = 0; w < 50; w++) {
    await wait(120);
    if (await run(`return studio.spec && !studio.checking && studio.spec.parts.some(p => p.type === 'ne555')`)) break;
  }
  const switchedBare = await run(`
    if (document.querySelector('#sheet').hidden) document.querySelector('#details')?.click();
    const sel = document.querySelector('#details-power');
    if (!sel || sel.disabled) return false;
    sel.value = '18650-bare';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  `);
  if (!switchedBare) {
    errors.push('Details #details-power select missing or disabled on still circuit');
    return;
  }
  for (let w = 0; w < 80; w++) {
    await wait(150);
    if (await run(`return !studio.checking && studio.spec.parts.some(p => p.type === 'cell18650-tabs' || p.type === 'cell18650') && !studio.spec.parts.some(p => p.type === 'af-2465-powerboost-1000c')`)) break;
  }
  const bareState = await run(`
    return {
      hasCell: studio.spec.parts.some(p => p.type === 'cell18650-tabs' || p.type === 'cell18650') && !studio.spec.parts.some(p => p.type === 'af-2465-powerboost-1000c'),
      dangerShown: !document.querySelector('#danger').hidden,
      hasProtectBtn: Boolean(document.querySelector('#details-add-protection')),
    };
  `);
  if (!bareState?.hasCell || !bareState.dangerShown || !bareState.hasProtectBtn) {
    errors.push(`Details bare 18650 check failed: ${JSON.stringify(bareState)}`);
    return;
  }
  await run(`document.querySelector('#details-add-protection')?.click();`);
  for (let w = 0; w < 80; w++) {
    await wait(150);
    if (await run(`return !studio.checking && studio.spec.parts.some(p => p.type === 'af-2465-powerboost-1000c')`)) break;
  }
  const protState = await run(`
    return {
      hasHolder: studio.spec.parts.some(p => p.type === 'cell18650-tabs' || p.type === 'kc-batteryholder-18650'),
      hasBoost: studio.spec.parts.some(p => p.type === 'af-2465-powerboost-1000c'),
      dangerHidden: document.querySelector('#danger').hidden,
    };
  `);
  if (!protState?.hasHolder || !protState.hasBoost || !protState.dangerHidden) {
    errors.push(`Details "Add a protection board" failed: ${JSON.stringify(protState)}`);
  }
  await press('#undo');
  await wait(160);
  await press('#undo');
  await wait(160);
  await run(`if (!document.querySelector('#sheet').hidden) document.querySelector('#sheet-close')?.click();`);
}

/** Open the Look sheet, tap a fitting style picture and a room picture, then close it. */
async function tryLookSheet() {
  await run(`
    studio.welcome?.setOpen(false);
    if (document.querySelector('#look-sheet').hidden) document.querySelector('#look-open')?.click();
  `);
  await wait(120);
  await press('[data-look-style]');
  await wait(120);
  await press('[data-look-room]');
  await wait(100);
  await run(`document.querySelector('#look-close')?.click();`);
}

async function checkCreditsAndLicences() {
  const err = await run(`
    if (document.body.classList.contains('welcome-open')) {
      document.querySelector('#welcome-edit')?.click();
      await new Promise(r => setTimeout(r, 80));
    }
    const extras = document.querySelector('#extras');
    if (extras?.hidden) document.querySelector('#more')?.click();
    await new Promise(r => setTimeout(r, 40));
    document.querySelector('#credits-open')?.click();
    await new Promise(r => setTimeout(r, 80));
    const sheet = document.querySelector('#credits-sheet');
    if (!sheet || sheet.hidden) return 'credits sheet did not open';
    const localLinks = [...sheet.querySelectorAll('a[href^="./"]')];
    if (localLinks.length < 4) return 'expected >= 4 local licence links in credits sheet, got ' + localLinks.length;
    for (const link of localLinks) {
      const resp = await fetch(link.href);
      if (!resp.ok) return 'licence link ' + link.getAttribute('href') + ' returned ' + resp.status;
    }
    const sourceLink = sheet.querySelector('#credits-source');
    if (!sourceLink || sourceLink.href !== 'https://github.com/williavs/ohmigami') return 'credits sheet missing GPL source link';
    document.querySelector('#credits-close')?.click();
    if (!extras?.hidden) document.querySelector('#more')?.click();
    return '';
  `);
  if (err) errors.push(`credits & licences: ${err}`);
}

const deeds = {
  'long drag': () => drag(120),
  'short drag': () => drag(12),
  'far drag': () => drag(50, 'far'),
  'touch and two fingers': touchAndTwoFingers,
  'height and tilt': heightAndTilt,
  'make 30-50 parts': makeLargeCircuit,
  'quick-add 2-tap LED & layout': quickAddTwoTapAndLayout,
  'quick-add search & kinds': quickAddSearchKindsAndMore,
  'parts button 1-tap add': partsButtonOneTapAdd,
  'kinetic play & stop': kineticPlayAndStop,
  'drag while turning': dragWhileTurning,
  'make things that move': makeThingsThatMove,
  'ferris seat lights': ferrisSeatLights,
  'welcome & gallery': welcomeAndGallery,
  'credits & licences': checkCreditsAndLicences,
  'header pins switch': toggleHeaderPinsDeed,
  'details power control': detailsPowerControlDeed,
  'speed knob': () => run(`const r=document.querySelector('#play-speed');if(r?.offsetParent){r.value=String(Math.floor(${random()}*101));r.dispatchEvent(new Event('input',{bubbles:true}))}`),
  'rapid make/another/fix': rapidButtonsAndWhileDragging,
  'switch mid-action': switchMidAction,
  'save and reopen': saveAndReopen,
  'bad files': badFiles,
  guide: checkGuide,
  'paper to brass': checkPaperToBrass,
  'window sizes': windowSizes,
  'back and forward': backAndForward,
  'webgl context loss': webglContextLoss,
  circuit: () => choose('#spec'),
  'look sheet': tryLookSheet,
  style: async () => {
    await run(`if (document.querySelector('#look-sheet').hidden) document.querySelector('#look-open')?.click();`);
    await wait(80);
    await press('[data-look-style]');
    await run(`document.querySelector('#look-close')?.click();`);
  },
  room: async () => {
    await run(`if (document.querySelector('#look-sheet').hidden) document.querySelector('#look-open')?.click();`);
    await wait(80);
    await press('[data-look-room]');
    await run(`document.querySelector('#look-close')?.click();`);
  },
  'wire dia': () => run(`
    const el = document.querySelector('#dia');
    if (!el) return;
    el.value = String([1, 1.5, 2, 2.5][Math.floor(${random()} * 4)]);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  `),
  'undo and redo': async () => {
    for (let i = 0; i < 4; i++) await press(pick(['#undo', '#redo']));
  },
  'fix it': async () => {
    await press('#fix');
    await wait(random() * 800);
  },
  'parts sheet': () => press('#parts-open'),
  'parts choice': () => run(`
    const l=[...document.querySelectorAll('#make-body select,#make-body button:not(#make-submit):not([data-part-add])')].filter(e=>e.offsetParent&&!e.disabled);
    const e=l[Math.floor(${random()}*l.length)];
    if(!e) return;
    if(e.tagName==='SELECT'){ e.selectedIndex=Math.floor(${random()}*e.options.length); e.dispatchEvent(new Event('change',{bubbles:true})); }
    else e.click();
  `),
  'make it': async () => {
    await press('#make-submit');
    await wait(random() * 1200);
    await pageSettled();
  },
  'dock button': () => press('#dock button:not(#guide):not(#save)'),
  'picker tile': () => press('#make-sheet .tile-add'),
  'kind chip': () => press('#make-sheet .kind-chip'),
  'status wire': () => press('.wire-gap'),
  close: () => press('.sheet-close-btn'),
};

// Every run must exercise all critical deeds at least once, interleaved with random hammering.
const requiredDeeds = [
  'welcome & gallery',
  'credits & licences',
  'header pins switch',
  'details power control',
  'far drag',
  'touch and two fingers',
  'height and tilt',
  'save and reopen',
  'bad files',
  'make 30-50 parts',
  'quick-add 2-tap LED & layout',
  'quick-add search & kinds',
  'parts button 1-tap add',
  'kinetic play & stop',
  'drag while turning',
  'make things that move',
  'ferris seat lights',
  'rapid make/another/fix',
  'switch mid-action',
  'guide',
  'paper to brass',
  'window sizes',
  'back and forward',
  'webgl context loss',
];
// Seeded shuffle of required deeds
for (let i = requiredDeeds.length - 1; i > 0; i--) {
  const j = Math.floor(random() * (i + 1));
  [requiredDeeds[i], requiredDeeds[j]] = [requiredDeeds[j], requiredDeeds[i]];
}

const randomPool = [
  ...Object.keys(deeds).filter(k => k !== 'make 30-50 parts' && k !== 'guide' && k !== 'bad files'),
  'long drag',
  'long drag',
  'short drag',
  'far drag',
  'height and tilt',
  'touch and two fingers',
  'circuit',
];

const startedAt = Date.now();
const until = startedAt + Number(seconds) * 1000;
let count = 0;
let invariantError = '';
const slowest = {};
const heapSamples = [];

async function sampleHeap(forceGc = false) {
  if (forceGc) await send('HeapProfiler.collectGarbage').catch(() => {});
  const mb = await run(`return performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null`);
  if (typeof mb === 'number') heapSamples.push({ sec: Math.round((Date.now() - startedAt) / 1000), mb });
  return mb;
}

await sampleHeap(true);

try {
  while (Date.now() < until && !errors.length && !invariantError) {
    const name = requiredDeeds.length > 0 && (count % 2 === 1 || Date.now() > until - requiredDeeds.length * 3500)
      ? requiredDeeds.shift()
      : pick(randomPool);
    log.push(name);
    count++;

    if (name !== 'welcome & gallery') {
      await run(`if (studio.welcome?.isOpen) studio.welcome.setOpen(false);`);
    }
    await run(`await new Promise(requestAnimationFrame); window.__hammer.reset();`);
    const timedOut = await Promise.race([
      deeds[name]().then(() => false),
      wait(35_000).then(() => true),
    ]);
    if (timedOut) {
      errors.push(`stuck for 35 s in "${name}"`);
      break;
    }

    const froze = await Promise.race([
      run(`await new Promise(requestAnimationFrame); return Math.round(window.__hammer.worst) + ' ' + studio.spec.parts.length + ' parts (lt=' + Math.round(window.__hammer.longTask) + ')'`),
      wait(9_000).then(() => undefined),
    ]);
    if (froze === undefined) {
      errors.push(`the page stopped answering after "${name}"`);
      break;
    }
    if (parseInt(froze, 10) > (parseInt(slowest[name], 10) || 0)) slowest[name] = froze;

    invariantError = (await Promise.race([
      run(`return window.__checkInvariants()`),
      wait(9_000).then(() => 'the page no longer answers'),
    ])) ?? '';
    if (invariantError) break;

    // Verify undo then redo roundtrip after edit deeds (without distorting the deed's freeze timing).
    if (['short drag', 'far drag', 'height and tilt', 'style', 'wire dia'].includes(name)) {
      await verifyUndoRedoRoundtrip();
      if (errors.length) break;
    }

    if (count % 12 === 0) await sampleHeap(false);
  }

  await sampleHeap(true);

  // Memory growth check for runs >= 120 s (using post-GC samples: baseline vs final).
  let memSummary = '';
  if (heapSamples.length >= 2) {
    const first = heapSamples[0].mb;
    const peak = Math.max(...heapSamples.map(s => s.mb));
    const last = heapSamples[heapSamples.length - 1].mb;
    memSummary = `, heap ${first}->${last} MB (peak ${peak} MB)`;
    if (Number(seconds) >= 120 && last > first + 120 && last > first * 3.0) {
      errors.push(`unbounded memory growth: heap ${first} MB -> ${last} MB after GC`);
    }
  }

  const end = await Promise.race([
    run(`return JSON.stringify({parts:studio.spec.parts.length,faults:studio.last.faults.length})`),
    wait(3000),
  ]);

  const load1 = os.loadavg()[0];
  const freezeLimitMs = load1 > 8 ? 200 : 100;
  const sortedFreezes = Object.entries(slowest).sort((a, b) => parseInt(b[1], 10) - parseInt(a[1], 10));
  const worstDeed = sortedFreezes[0];
  // Known engine fault, printed as KNOWN and still failed: making a 50-59 part circuit freezes 240-330 ms.
  const knownFreeze = d => /^make 30-50 parts [0-9]+ 5[0-9] parts/.test(d);
  if (worstDeed && parseInt(worstDeed[1], 10) > freezeLimitMs) {
    errors.push(`freeze ${worstDeed[0]} ${worstDeed[1]} > ${freezeLimitMs} ms limit (load ${load1.toFixed(1)})${knownFreeze(worstDeed[0]) ? ' (known)' : ''}`);
  }

  const failed = errors.length || invariantError;
  const freezeLines = sortedFreezes.map(([deed, ms]) => `${deed}: ${ms}`).join('; ');
  console.log(
    `hammer seed ${seed} ${width}x${height}: ${failed ? 'BROKE' : 'ok'}, ${count} deeds, ${end}${memSummary}, load=${load1.toFixed(1)} (limit ${freezeLimitMs} ms)\n` +
    `  freezes (ms): ${freezeLines}` +
    (failed ? `\n  FAIL: ${invariantError || errors[0]}${consoleErrors.length ? `\n  console.error: ${consoleErrors.slice(-2).join(' | ')}` : ''}\n  last deeds: ${log.slice(-12).join(', ')}` : ''),
  );
  cleanup();
  process.exit(failed ? 1 : 0);
} catch (error) {
  console.error(`hammer seed ${seed} ${width}x${height}: BROKE\n  ${error instanceof Error ? error.stack : String(error)}\n  last deeds: ${log.slice(-12).join(', ')}`);
  cleanup();
  process.exit(1);
}
