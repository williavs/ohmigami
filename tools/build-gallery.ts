// Generates public/gallery/<slug>.png from the real running page for every tile in GALLERY_TILES,
// verifying 0 faults and 0 page errors in each circuit's chosen style and room.
import fs from 'node:fs';
import path from 'node:path';
import { GALLERY_TILES } from '../src/hud/welcome.ts';
import { launchHeadlessChrome } from './chrome-lifecycle.mjs';

const [address = 'http://127.0.0.1:41805', outDir = 'public/gallery', onlySlug] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const { port: debugPort, attachSocket, cleanup } = launchHeadlessChrome({ prefix: 'build-gallery-', width: 640, height: 400 });

let tab: { webSocketDebuggerUrl: string } | undefined;
for (let i = 0; i < 60 && !tab; i++) {
  await wait(250);
  tab = await fetch(`http://127.0.0.1:${debugPort}/json`)
    .then(r => r.json())
    .then((l: { type: string; webSocketDebuggerUrl: string }[]) => l.find(t => t.type === 'page'))
    .catch(() => undefined);
}
if (!tab) {
  cleanup();
  throw new Error('Headless Chrome did not start.');
}

const socket = new WebSocket(tab.webSocketDebuggerUrl);
attachSocket(socket);
const pending = new Map<number, (res: any) => void>();
const pageErrors: string[] = [];
let msgId = 0;

await new Promise<void>(done => { socket.onopen = () => done(); });
socket.onmessage = ({ data }) => {
  const m = JSON.parse(String(data));
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  }
  pending.get(m.id)?.(m.result);
  pending.delete(m.id);
};

const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>(done => {
    pending.set(++msgId, done);
    socket.send(JSON.stringify({ id: msgId, method, params }));
  });

const evaluate = async (expression: string) =>
  (await send('Runtime.evaluate', { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true }))?.result?.value;

await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 640, height: 400, deviceScaleFactor: 2, mobile: false });
await send('Page.navigate', { url: `${address}/?studio=1` });
await wait(3200);

for (const tile of GALLERY_TILES.filter(t => !onlySlug || t.slug === onlySlug)) {
  await evaluate(`
    const sel = document.querySelector('#spec');
    sel.value = ${JSON.stringify(tile.slug)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  `);
  for (let w = 0; w < 60; w++) {
    await wait(120);
    const done = await evaluate(`return studio.spec && !studio.checking`);
    if (done) break;
  }
  await evaluate(`
    studio.play.stopImmediately();
    studio.setRoom(${JSON.stringify(tile.room)});
    if (!studio.spec.kinetic) {
      studio.setStyle(${JSON.stringify(tile.style)});
    }
  `);
  for (let w = 0; w < 60; w++) {
    await wait(120);
    const done = await evaluate(`return studio.spec && !studio.checking`);
    if (done) break;
  }
  const check = await evaluate(`
    if (studio.spec.kinetic) {
      studio.play.start();
      for (let i = 0; i < 24; i++) studio.play.stepBySeconds(0.05);
    }
    studio.frameOnlyMode(true);
    return { faults: studio.last.faults.length, texts: studio.last.faults.map(fault => fault.text), timedOut: studio.last.timedOut, err: document.querySelector('#error').hidden ? '' : document.querySelector('#error').textContent };
  `);
  await wait(250);
  if (!check || typeof check.faults !== 'number' || check.err || check.faults > 0) {
    cleanup();
    throw new Error(`Gallery tile ${tile.slug} failed checks: ${JSON.stringify(check)}`);
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const filePath = path.join(outDir, `${tile.slug}.png`);
  fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
  console.log('Generated gallery tile', filePath);
}

cleanup();
if (pageErrors.length) throw new Error(`Page errors: ${pageErrors.join('; ')}`);
console.log(`Generated ${GALLERY_TILES.length} verified gallery tiles in ${outDir}`);
