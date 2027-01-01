// Builds a clean release with tools/make-release.mjs (or uses a passed folder),
// proves the leak scanner catches a planted hit, serves the folder strictly under /ohmigami/,
// opens index, guide, and draw in headless Chrome, and fails on any 404, console error,
// or request to another host.
// Usage:
//   node tools/test-release.mjs [release-dir]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadlessChrome } from './chrome-lifecycle.mjs';
import { makeRelease } from './make-release.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOUNT_PREFIX = '/ohmigami';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.bin': 'application/octet-stream',
};

const wait = ms => new Promise(done => setTimeout(done, ms));

function startSubfolderServer(rootDir) {
  const serverHits = [];
  const server404s = [];
  const rootAbs = path.resolve(rootDir);

  const server = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const urlPath = rawUrl.split('?')[0];
    serverHits.push(urlPath);

    // Strictly mount under /ohmigami/ — any root-relative escape returns 404.
    if (urlPath !== MOUNT_PREFIX && !urlPath.startsWith(`${MOUNT_PREFIX}/`)) {
      server404s.push(urlPath);
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(`Not under ${MOUNT_PREFIX}/: ${urlPath}`);
      return;
    }

    let rel = urlPath.slice(MOUNT_PREFIX.length) || '/';
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const filePath = path.resolve(rootAbs, '.' + decodeURIComponent(rel));
    if (!filePath.startsWith(rootAbs + path.sep) && filePath !== rootAbs) {
      server404s.push(urlPath);
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      server404s.push(urlPath);
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(`Missing: ${urlPath}`);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, serverHits, server404s });
    });
  });
}

function proveScannerCatchesPlantedHit() {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohmigami-scan-probe-'));
  try {
    const plantedPath = ['', 'Users', 'example', 'projects', 'secret'].join('/');
    const plantedMail = ['leak', 'example.com'].join('@');
    fs.writeFileSync(
      path.join(probeDir, 'planted.txt'),
      `safe line\nleaked path: ${plantedPath}\nleaked mail: ${plantedMail}\n`,
      'utf8',
    );
    const proc = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'tools/make-release.mjs'), '--scan-only', probeDir],
      { encoding: 'utf8' },
    );
    assert.equal(proc.status, 1, `expected scanner exit 1 on planted hit, got ${proc.status}`);
    assert.match(proc.stderr, /home-path/, 'scanner stderr must report home-path rule');
    assert.match(proc.stderr, /email/, 'scanner stderr must report email rule');
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

function verifyReleaseLayout(dir) {
  assert.ok(fs.existsSync(path.join(dir, '.nojekyll')), 'missing .nojekyll');
  assert.ok(fs.existsSync(path.join(dir, 'THIRD-PARTY-LICENSES.txt')), 'missing THIRD-PARTY-LICENSES.txt');
  assert.ok(fs.existsSync(path.join(dir, 'parts/LICENSE.md')), 'missing parts/LICENSE.md');
  assert.ok(fs.existsSync(path.join(dir, 'lib/LICENSE.md')), 'missing lib/LICENSE.md');
  assert.ok(fs.existsSync(path.join(dir, 'fonts/LICENSE.txt')), 'missing fonts/LICENSE.txt');
  assert.ok(!fs.existsSync(path.join(dir, 'specs')), 'specs/ must be excluded from release');
  assert.ok(!fs.existsSync(path.join(dir, 'layouts')), 'layouts/ must be excluded from release');
  assert.ok(!fs.existsSync(path.join(dir, 'lab')), 'lab/ must be excluded from release');

  const readyIndex = JSON.parse(fs.readFileSync(path.join(dir, 'ready/index.json'), 'utf8'));
  const expectedReady = new Set(['index.json', ...readyIndex.map(e => `${e.name}.json`)]);
  const actualReady = fs.readdirSync(path.join(dir, 'ready'));
  for (const f of actualReady) {
    assert.ok(expectedReady.has(f), `unlisted ready file leaked into release: ready/${f}`);
  }
}

async function runBrowserSubfolderCheck(releaseDir) {
  const { server, port, server404s } = await startSubfolderServer(releaseDir);
  const allowedOrigin = `http://127.0.0.1:${port}`;
  const baseUrl = `${allowedOrigin}${MOUNT_PREFIX}`;

  const { port: cdpPort, attachSocket, cleanup } = launchHeadlessChrome({
    prefix: 'release-test-',
    width: 1280,
    height: 800,
  });

  const errors = [];
  const externalRequests = [];
  const httpErrors = [];

  try {
    let tab;
    for (let i = 0; i < 60 && !tab; i++) {
      await wait(250);
      tab = await fetch(`http://127.0.0.1:${cdpPort}/json`)
        .then(r => r.json())
        .then(list => list.find(t => t.type === 'page'))
        .catch(() => undefined);
    }
    assert.ok(tab, 'Chrome never opened a debugging tab');

    const socket = new WebSocket(tab.webSocketDebuggerUrl);
    attachSocket(socket);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });

    const pending = new Map();
    let msgId = 0;
    socket.onmessage = ({ data }) => {
      const m = JSON.parse(String(data));
      if (m.method === 'Runtime.exceptionThrown') {
        const desc = m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text;
        errors.push(`exception: ${desc}`);
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        const desc = (m.params.args ?? []).map(a => a.description ?? a.value ?? '').join(' ').trim();
        errors.push(`console.error: ${desc}`);
      } else if (m.method === 'Log.entryAdded' && m.params.entry?.level === 'error') {
        errors.push(`log.error: ${m.params.entry.text} (${m.params.entry.url ?? ''})`);
      } else if (m.method === 'Network.requestWillBeSent') {
        const url = m.params.request?.url ?? '';
        if (/^https?:\/\//i.test(url)) {
          const parsed = new URL(url);
          if (parsed.origin !== allowedOrigin) {
            externalRequests.push(url);
          }
        }
      } else if (m.method === 'Network.responseReceived') {
        const status = m.params.response?.status ?? 0;
        const url = m.params.response?.url ?? '';
        if (status >= 400) httpErrors.push(`${status} ${url}`);
      } else if (m.method === 'Network.loadingFailed' && !m.params.canceled) {
        errors.push(`network.failed: ${m.params.errorText} (${m.params.type})`);
      }
      pending.get(m.id)?.(m.result);
      pending.delete(m.id);
    };

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++msgId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP timeout on ${method}`));
        }, 20_000);
        pending.set(id, result => {
          clearTimeout(timer);
          resolve(result);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });

    const evalJs = async expr => {
      const res = await send('Runtime.evaluate', {
        expression: `(async()=>{${expr}})()`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res?.exceptionDetails) {
        errors.push(`eval exception: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
      }
      return res?.result?.value;
    };

    await send('Runtime.enable');
    await send('Log.enable');
    await send('Page.enable');
    await send('Network.enable');

    // 1. Open /ohmigami/ (index.html)
    await send('Page.navigate', { url: `${baseUrl}/` });
    let indexReady = false;
    for (let i = 0; i < 80; i++) {
      await wait(200);
      indexReady = Boolean(await evalJs(`return Boolean(window.studio?.spec && window.studio?.last && !window.studio?.checking)`));
      if (indexReady) break;
    }
    const indexWhy = indexReady ? '' : await evalJs(`return JSON.stringify({ready: document.readyState, studio: typeof window.studio, err: document.querySelector('#error')?.textContent, title: document.title, body: document.body.innerText.slice(0, 120)});`);
    assert.ok(indexReady, `index.html did not finish loading under /ohmigami/ ${indexWhy} ${errors.join(' | ')}`);
    await wait(300);

    const indexCheck = await evalJs(`
      const err = document.querySelector('#error');
      if (err && !err.hidden && err.textContent.trim()) return 'page error: ' + err.textContent.trim();
      const welcomeDraft = document.querySelector('.welcome-draft')?.textContent ?? '';
      if (!welcomeDraft.includes('Draft: nobody has built this yet.')) return 'welcome missing draft line';
      const welcomeCredits = document.querySelector('#welcome-credits');
      if (!welcomeCredits) return 'welcome missing credits link';
      if (!(await fetch(welcomeCredits.href)).ok) return 'welcome credits fetch failed';
      const welcomeSource = document.querySelector('#welcome-source');
      if (!welcomeSource || welcomeSource.href !== 'https://github.com/williavs/ohmigami') return 'welcome missing source link';

      // Verify all welcome gallery tiles loaded cleanly
      const imgs = [...document.querySelectorAll('.gallery-tile img')];
      if (imgs.length < 10) return 'expected >= 10 gallery tiles, got ' + imgs.length;
      for (const img of imgs) {
        img.loading = 'eager';
        if (!img.complete) await new Promise(r => { img.onload = r; img.onerror = r; setTimeout(r, 4000); });
        if (!img.complete || img.naturalWidth === 0) return 'broken gallery image: ' + img.src;
      }

      // Open Workbench, Details, Credits, and Parts (exercises part-thumbs under /ohmigami/)
      document.querySelector('#welcome-edit').click();
      await new Promise(r => setTimeout(r, 150));
      document.querySelector('#details').click();
      await new Promise(r => setTimeout(r, 100));
      const draftNote = document.querySelector('#draft-note')?.textContent ?? '';
      if (!draftNote.includes('Draft: nobody has built this yet.')) return 'details missing draft line';
      document.querySelector('#sheet-close').click();

      document.querySelector('#more').click();
      document.querySelector('#credits-open').click();
      await new Promise(r => setTimeout(r, 100));
      const links = [...document.querySelectorAll('#credits-sheet a[href^="./"]')];
      if (links.length < 4) return 'credits sheet missing local licence links';
      for (const a of links) {
        const r = await fetch(a.href);
        if (!r.ok) return 'credits link failed: ' + a.getAttribute('href') + ' -> ' + r.status;
      }
      const creditsSource = document.querySelector('#credits-source');
      if (!creditsSource || creditsSource.href !== 'https://github.com/williavs/ohmigami') return 'credits sheet missing source link';
      document.querySelector('#credits-close').click();

      document.querySelector('#parts-open').click();
      const search = document.querySelector('#pick-search');
      if (!search) return 'parts picker missing #pick-search';
      await new Promise(r => setTimeout(r, 150));
      const tiles = () => [...document.querySelectorAll('#make-sheet .picker-tile')];
      for (let i = 0; i < 60 && tiles().length === 0; i++) await new Promise(r => setTimeout(r, 100));
      if (tiles().length === 0) return 'parts picker rendered 0 tiles';
      search.value = 'knob';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 100));
        if (tiles().some(t => /knob/i.test(t.textContent || ''))) break;
      }
      const found = tiles();
      if (found.length === 0) return 'parts picker search "knob" rendered no tiles';
      const knobTiles = found.filter(t => /knob/i.test(t.textContent || ''));
      if (!knobTiles.length) return 'parts picker search "knob" found no knob: ' + found.map(t => t.textContent).join(', ');
      await new Promise(r => setTimeout(r, 1200));
      const thumbs = knobTiles.slice(0, 4).map(t => t.querySelector('img')).filter(Boolean);
      if (!thumbs.length) return 'parts picker knob tiles have no thumbnails';
      for (const img of thumbs) {
        if (img.decode) await img.decode().catch(() => {});
        if (!img.complete || img.naturalWidth === 0) return 'broken picker thumb for: ' + (img.closest('.picker-tile')?.textContent ?? '');
      }
      document.querySelector('#make-close').click();

      // Seed sessionStorage with a listed ready circuit so guide.html renders real sheets under /ohmigami/
      const firstReady = (await (await fetch('./ready/index.json')).json())[0]?.name;
      const readyRes = await fetch('./ready/' + firstReady + '.json');
      if (!readyRes.ok) return 'first ready circuit failed to fetch: ' + firstReady + ' -> ' + readyRes.status;
      const blinkSpec = await readyRes.text();
      sessionStorage.setItem('wire-studio-guide-spec', blinkSpec);
      sessionStorage.removeItem('wire-studio-guide-built');
      return '';
    `);
    assert.equal(indexCheck, '', `index.html check failed: ${indexCheck} (page errors: ${errors.join(' | ')})`);

    // 2. Open /ohmigami/guide.html
    await send('Page.navigate', { url: `${baseUrl}/guide.html` });
    let guideReady = false;
    for (let i = 0; i < 100; i++) {
      await wait(200);
      guideReady = Boolean(await evalJs(`
        const btn = document.querySelector('#print');
        const sheets = document.querySelectorAll('#sheets .sheet').length;
        return Boolean(btn && !btn.disabled && sheets > 0);
      `));
      if (guideReady) break;
    }
    const guideWhy = guideReady ? '' : await evalJs(`return JSON.stringify({href: location.href, sheets: document.querySelectorAll('#sheets .sheet').length, print: document.querySelector('#print')?.disabled, err: document.querySelector('#error')?.textContent, ready: document.readyState});`);
    assert.ok(guideReady, `guide.html did not render sheets under /ohmigami/ ${guideWhy} ${errors.join(' | ')}`);
    const guideCheck = await evalJs(`
      const err = document.querySelector('#error');
      if (err && !err.hidden && err.textContent.trim()) return 'guide error: ' + err.textContent.trim();
      const draft = document.querySelector('#guide-draft')?.textContent ?? '';
      if (!draft.includes('Draft: nobody has built this yet.')) return 'guide nav missing draft line';
      const credits = document.querySelector('#guide-credits');
      if (!credits) return 'guide missing credits link';
      if (!(await fetch(credits.href)).ok) return 'guide credits fetch failed';
      const source = document.querySelector('#guide-source');
      if (!source || source.href !== 'https://github.com/williavs/ohmigami') return 'guide missing source link';
      return '';
    `);
    assert.equal(guideCheck, '', `guide.html check failed: ${guideCheck}`);

    // 3. Open /ohmigami/draw.html
    await send('Page.navigate', { url: `${baseUrl}/draw.html` });
    let drawReady = false;
    for (let i = 0; i < 60; i++) {
      await wait(200);
      drawReady = Boolean(await evalJs(`return Boolean(window.drawStudio?.assembled?.segments?.length)`));
      if (drawReady) break;
    }
    assert.ok(drawReady, 'draw.html did not initialize under /ohmigami/');
    const drawCheck = await evalJs(`
      const err = document.querySelector('#error');
      if (err && !err.hidden && err.textContent.trim()) return 'draw error: ' + err.textContent.trim();
      const draft = document.querySelector('#draw-credit-line')?.textContent ?? '';
      if (!draft.includes('Draft: nobody has built this yet.')) return 'draw missing draft note';
      const credits = document.querySelector('#draw-credits');
      if (!credits) return 'draw missing credits link';
      if (!(await fetch(credits.href)).ok) return 'draw credits fetch failed';
      const source = document.querySelector('#draw-source');
      if (!source || source.href !== 'https://github.com/williavs/ohmigami') return 'draw missing source link';
      const count = window.drawStudio.renderPrint();
      if (count < 1) return 'draw print rendered 0 sheets';
      const html = document.querySelector('#print-sheets').innerHTML;
      if (!html.includes('Draft: nobody has built this yet.')) return 'draw print sheet missing draft line';
      if (!html.includes('100 mm')) return 'draw print sheet missing 100 mm check line';
      return '';
    `);
    assert.equal(drawCheck, '', `draw.html check failed: ${drawCheck}`);

    assert.deepEqual(server404s, [], `HTTP 404s on server: ${server404s.join(', ')}`);
    assert.deepEqual(httpErrors, [], `HTTP >=400 in browser: ${httpErrors.join(', ')}`);
    assert.deepEqual(externalRequests, [], `Requests to another host: ${externalRequests.join(', ')}`);
    assert.deepEqual(errors, [], `Console/runtime errors: ${errors.join(' | ')}`);
  } finally {
    cleanup();
    await new Promise(resolve => server.close(resolve));
  }
}

const passedDir = process.argv[2];
const ownTemp = !passedDir;
const releaseDir = passedDir ? path.resolve(passedDir) : fs.mkdtempSync(path.join(os.tmpdir(), 'ohmigami-release-'));

try {
  proveScannerCatchesPlantedHit();
  if (ownTemp) {
    const res = makeRelease(releaseDir);
    assert.equal(res.hits.length, 0, `release scan found ${res.hits.length} leak(s): ${JSON.stringify(res.hits.slice(0, 5))}`);
  }
  verifyReleaseLayout(releaseDir);
  await runBrowserSubfolderCheck(releaseDir);
  console.log('release: all passed (scanner proof + /ohmigami/ index, guide, draw: 0 404s, 0 console errors, 0 external requests)');
} finally {
  if (ownTemp) {
    fs.rmSync(releaseDir, { recursive: true, force: true });
  }
}
