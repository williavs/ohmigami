// Shared headless Chrome launcher with guaranteed cleanup on SIGTERM, SIGINT, SIGHUP,
// uncaught errors, normal exit, and parent-process death. Spawns Chrome in its own process
// group so every GPU/renderer helper dies together and deletes the temporary profile folder.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function sleepSync(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* wait briefly for OS to reap helper file handles */ }
}

export function launchHeadlessChrome({
  prefix = 'wire-chrome-',
  width = 1456,
  height = 812,
  extraArgs = [],
} = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const chrome = spawn(
    CHROME_BIN,
    [
      '--headless=new',
      '--use-gl=angle',
      '--use-angle=metal',
      ...extraArgs,
      `--window-size=${width},${height}`,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore', detached: true },
  );

  let socket;
  let cleaned = false;
  const initialPpid = process.ppid;

  function killProcessGroup() {
    if (chrome.pid) {
      try { process.kill(-chrome.pid, 'SIGKILL'); } catch {}
    }
    try { chrome.kill('SIGKILL'); } catch {}
  }

  function removeProfile() {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (!fs.existsSync(profile)) return;
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        return;
      } catch {
        sleepSync(40);
      }
    }
  }

  const parentWatch = setInterval(() => {
    let parentAlive = process.ppid === initialPpid && process.ppid > 1;
    if (parentAlive) {
      try { process.kill(initialPpid, 0); } catch { parentAlive = false; }
    }
    if (!parentAlive) {
      cleanup();
      process.exit(1);
    }
  }, 500);
  parentWatch.unref();

  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    clearInterval(parentWatch);
    try { socket?.close(); } catch {}
    killProcessGroup();
    sleepSync(60);
    removeProfile();
  }

  const onSignal = (code) => {
    cleanup();
    process.exit(code);
  };
  process.once('SIGTERM', () => onSignal(143));
  process.once('SIGINT', () => onSignal(130));
  process.once('SIGHUP', () => onSignal(129));
  process.once('uncaughtException', err => {
    console.error(err);
    cleanup();
    process.exit(1);
  });
  process.once('unhandledRejection', err => {
    console.error(err);
    cleanup();
    process.exit(1);
  });
  process.once('exit', () => cleanup());

  return {
    chrome,
    profile,
    port,
    attachSocket(ws) { socket = ws; },
    cleanup,
  };
}
