// Builds a clean static release folder ready for GitHub Pages (/ohmigami/),
// strips dev-only files, writes .nojekyll, and scans every output file for leaks.
// Usage:
//   node tools/make-release.mjs <out-dir>
//   node tools/make-release.mjs --scan-only <dir>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TEXT_EXTENSIONS = new Set([
  '.html', '.htm', '.js', '.mjs', '.cjs', '.css', '.json', '.txt', '.md', '.svg', '.xml', '.map',
]);

const LEAK_RULES = [
  { name: 'home-path', pattern: /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|~\/(?:projects|\.claude|\.cache|\.config)|[A-Z]:\\Users\\[A-Za-z0-9._-]+)/g },
  { name: 'email', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { name: 'ts-net', pattern: /\.ts\.net\b/gi },
  { name: 'tailscale-ip', pattern: /\b100\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g },
  { name: 'secret-key', pattern: /(?:-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b|\b(?:password|api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*['"]?[A-Za-z0-9_./-]{6,})/gi },
];

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function scanPngChunks(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(sig)) return [];
  const textChunks = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('latin1');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt' || type === 'eXIf') {
      textChunks.push({ type, text: buf.subarray(dataStart, dataEnd).toString('latin1') });
    }
    offset = dataEnd + 4;
  }
  return textChunks;
}

// Random bytes in binaries look like mail addresses ("x at y dot zz"), so printable runs inside
// binaries are checked only for the exact words, paths and key shapes.
const BINARY_RULES = new Set(['home-path', 'ts-net', 'tailscale-ip', 'secret-key']);

function findHitsInText(relPath, content, rules = LEAK_RULES) {
  const hits = [];
  const lines = content.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    for (const rule of rules) {
      rule.pattern.lastIndex = 0;
      let match;
      while ((match = rule.pattern.exec(line)) !== null) {
        const start = Math.max(0, match.index - 24);
        const end = Math.min(line.length, match.index + match[0].length + 24);
        hits.push({
          file: relPath,
          line: idx + 1,
          rule: rule.name,
          match: match[0],
          snippet: line.slice(start, end).trim(),
        });
      }
    }
  }
  return hits;
}

export function scanReleaseDir(releaseDir) {
  const root = path.resolve(releaseDir);
  const files = walkFiles(root);
  const hits = [];
  let totalBytes = 0;

  for (const fullPath of files) {
    const relPath = path.relative(root, fullPath);
    const stat = fs.statSync(fullPath);
    totalBytes += stat.size;
    if (stat.size === 0) continue;

    const ext = path.extname(fullPath).toLowerCase();
    if (TEXT_EXTENSIONS.has(ext) || path.basename(fullPath).startsWith('.')) {
      const text = fs.readFileSync(fullPath, 'utf8');
      hits.push(...findHitsInText(relPath, text));
      continue;
    }

    const buf = fs.readFileSync(fullPath);
    if (ext === '.png') {
      for (const chunk of scanPngChunks(buf)) {
        hits.push(...findHitsInText(`${relPath}#${chunk.type}`, chunk.text));
      }
    }
    // Check printable ASCII runs inside binaries (.bin, .woff2, .png) for leaked paths/emails/keys.
    const runs = buf.toString('latin1').match(/[ -~]{8,}/g);
    if (runs) {
      hits.push(...findHitsInText(relPath, runs.join('\n'), LEAK_RULES.filter(r => BINARY_RULES.has(r.name))));
    }
  }

  return { filesCount: files.length, totalBytes, hits };
}

function assertSafeTargetDir(outDir) {
  const resolved = path.resolve(outDir);
  const home = path.resolve(os.homedir());
  if (
    resolved === path.parse(resolved).root ||
    resolved === home ||
    resolved === REPO_ROOT ||
    REPO_ROOT.startsWith(resolved + path.sep)
  ) {
    throw new Error(`Refusing unsafe output folder: ${resolved}`);
  }
  return resolved;
}

function pruneOutput(outDir) {
  // Remove dev/test-only folders and any lab pages.
  for (const rel of ['specs', 'layouts', 'lab']) {
    fs.rmSync(path.join(outDir, rel), { recursive: true, force: true });
  }
  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (entry.isFile() && /^lab/i.test(entry.name) && entry.name.endsWith('.html')) {
      fs.rmSync(path.join(outDir, entry.name), { force: true });
    }
  }

  // Keep only circuits listed in ready/index.json.
  const readyDir = path.join(outDir, 'ready');
  const readyIndexPath = path.join(readyDir, 'index.json');
  if (fs.existsSync(readyIndexPath)) {
    const listed = JSON.parse(fs.readFileSync(readyIndexPath, 'utf8'));
    const keep = new Set(['index.json']);
    for (const item of listed) {
      if (item && typeof item.name === 'string') keep.add(`${item.name}.json`);
    }
    for (const entry of fs.readdirSync(readyDir, { withFileTypes: true })) {
      if (!keep.has(entry.name)) {
        fs.rmSync(path.join(readyDir, entry.name), { recursive: true, force: true });
      }
    }
  }
}

export function makeRelease(targetDir) {
  const outDir = assertSafeTargetDir(targetDir);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const viteBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'vite');
  execFileSync(viteBin, ['build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });

  pruneOutput(outDir);
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');

  const scan = scanReleaseDir(outDir);
  return { outDir, ...scan };
}

function runSelfCheck() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohmigami-release-scan-'));
  try {
    fs.writeFileSync(path.join(dir, 'planted.txt'), 'mail: ' + ['leak', 'example.com'].join('@') + '\n', 'utf8');
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const chunk = (type, data) => {
      const out = Buffer.alloc(12 + data.length);
      out.writeUInt32BE(data.length, 0);
      out.write(type, 4, 4, 'latin1');
      data.copy(out, 8);
      return out;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    fs.writeFileSync(path.join(dir, 'planted.png'), Buffer.concat([
      sig, chunk('IHDR', ihdr), chunk('tEXt', Buffer.from('Author\0' + ['leak', 'example.com'].join('@'), 'latin1')), chunk('IEND', Buffer.alloc(0)),
    ]));
    // Random-looking binary bytes that form an email shape must NOT hit.
    fs.writeFileSync(path.join(dir, 'noise.bin'), Buffer.from('\x00\x01ab12' + '@' + 'cd34.ef\x00\x02', 'latin1'));
    const scan = scanReleaseDir(dir);
    const text = scan.hits.filter(h => h.file === 'planted.txt' && h.rule === 'email');
    const meta = scan.hits.filter(h => h.file === 'planted.png#tEXt' && h.rule === 'email');
    const noise = scan.hits.filter(h => h.file === 'noise.bin');
    if (text.length !== 1 || meta.length !== 1 || noise.length !== 0) {
      throw new Error(`make-release self-check failed: text=${text.length} png-metadata=${meta.length} binary-noise=${noise.length}`);
    }
    console.log('make-release self-check ok: email caught in text file and PNG metadata, ignored in binary noise');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runCli() {
  const args = process.argv.slice(2);
  if (args[0] === '--self-check') {
    runSelfCheck();
    return;
  }
  if (args[0] === '--scan-only' && args[1]) {
    const scan = scanReleaseDir(args[1]);
    if (scan.hits.length > 0) {
      for (const h of scan.hits) {
        console.error(`${h.file}:${h.line} [${h.rule}] ${h.match} :: ${h.snippet}`);
      }
      console.error(`make-release scan FAILED: ${scan.hits.length} hit(s) in ${scan.filesCount} files`);
      process.exit(1);
    }
    console.log(`make-release scan ok: 0 hits across ${scan.filesCount} files (${(scan.totalBytes / 1048576).toFixed(2)} MiB)`);
    return;
  }

  if (args.length !== 1 || args[0].startsWith('-')) {
    console.error('Usage: node tools/make-release.mjs <out-dir>');
    process.exit(1);
  }

  const result = makeRelease(args[0]);
  if (result.hits.length > 0) {
    for (const h of result.hits) {
      console.error(`${h.file}:${h.line} [${h.rule}] ${h.match} :: ${h.snippet}`);
    }
    console.error(`make-release FAILED: ${result.hits.length} leak hit(s) in ${result.outDir}`);
    process.exit(1);
  }

  console.log(
    `make-release ok: ${result.outDir} (${result.filesCount} files, ${(result.totalBytes / 1048576).toFixed(2)} MiB, .nojekyll written, 0 leak hits)`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
