// Build-time thumbnail renderer: renders a small crisp 96x96 transparent PNG picture
// from each real STEP .bin mesh in public/parts and public/lib into public/part-thumbs/.
// Pure Node (2x supersampled z-buffered software rasterizer + zlib PNG), deterministic and fast.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { PartMeta, Parts } from '../src/types.ts';

const OUT_DIR = 'public/part-thumbs';
const SIZE = 96;
const SS = 2;
const W = SIZE * SS;
const H = SIZE * SS;

// CRC32 table for PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodePngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function cross3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

const SRGB_TO_LIN = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function linToSrgbByte(v: number): number {
  const clamped = v <= 0 ? 0 : v >= 1 ? 1 : v;
  const s = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * (clamped ** (1 / 2.4)) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

// View basis: handsome front-right 3/4 view, elevated ~28 degrees, Z up.
const CAM_DIR = normalize3(0.58, -0.78, 0.56);
const CAM_RIGHT = normalize3(...cross3(0, 0, 1, CAM_DIR[0], CAM_DIR[1], CAM_DIR[2]));
// Wait: cross(up, viewDir) points left in right-handed coords; negate for right.
const RIGHT: [number, number, number] = [-CAM_RIGHT[0], -CAM_RIGHT[1], -CAM_RIGHT[2]];
const UP = normalize3(...cross3(CAM_DIR[0], CAM_DIR[1], CAM_DIR[2], RIGHT[0], RIGHT[1], RIGHT[2]));

// 3-point studio lighting in world space.
const KEY_L = normalize3(0.42, -0.55, 0.72);
const FILL_L = normalize3(-0.75, -0.35, 0.45);
const RIM_L = normalize3(-0.2, 0.85, 0.48);
const HALF_KEY = normalize3(KEY_L[0] + CAM_DIR[0], KEY_L[1] + CAM_DIR[1], KEY_L[2] + CAM_DIR[2]);

function renderMeshThumb(pos: Float32Array, idx: Uint32Array, rgb: Uint8Array): Uint8Array {
  const vertCount = pos.length / 3;
  // Project all vertices into camera basis (u = right, v = up, d = toward camera).
  const uArr = new Float32Array(vertCount);
  const vArr = new Float32Array(vertCount);
  const dArr = new Float32Array(vertCount);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity, minD = Infinity, maxD = -Infinity;

  for (let i = 0; i < vertCount; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const u = x * RIGHT[0] + y * RIGHT[1] + z * RIGHT[2];
    const v = x * UP[0] + y * UP[1] + z * UP[2];
    const d = x * CAM_DIR[0] + y * CAM_DIR[1] + z * CAM_DIR[2];
    uArr[i] = u;
    vArr[i] = v;
    dArr[i] = d;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }

  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;
  const midD = (minD + maxD) * 0.5;
  const span = Math.max(maxU - minU, maxV - minV, 0.5);
  // Subtle perspective for depth cues without distortion.
  const camDist = Math.max(span * 3.4, (maxD - minD) * 2.2, 2);

  // Recompute projected extents with perspective so part fills ~84% of thumbnail.
  const pxArr = new Float32Array(vertCount);
  const pyArr = new Float32Array(vertCount);
  let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const persp = camDist / Math.max(0.2, camDist - (dArr[i] - midD));
    const px = (uArr[i] - midU) * persp;
    const py = (vArr[i] - midV) * persp;
    pxArr[i] = px;
    pyArr[i] = py;
    if (px < pMinX) pMinX = px;
    if (px > pMaxX) pMaxX = px;
    if (py < pMinY) pMinY = py;
    if (py > pMaxY) pMaxY = py;
  }

  const pMidX = (pMinX + pMaxX) * 0.5;
  const pMidY = (pMinY + pMaxY) * 0.5;
  const pSpan = Math.max(pMaxX - pMinX, pMaxY - pMinY, 1e-4);
  const scale = (W * 0.84) / pSpan;

  for (let i = 0; i < vertCount; i++) {
    pxArr[i] = W * 0.5 + (pxArr[i] - pMidX) * scale;
    pyArr[i] = H * 0.5 - (pyArr[i] - pMidY) * scale;
  }

  const colorBuf = new Float32Array(W * H * 4);
  const depthBuf = new Float32Array(W * H);
  depthBuf.fill(-Infinity);

  const triCount = idx.length / 3;
  for (let t = 0; t < triCount; t++) {
    const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
    const x0 = pxArr[i0], y0 = pyArr[i0];
    const x1 = pxArr[i1], y1 = pyArr[i1];
    const x2 = pxArr[i2], y2 = pyArr[i2];

    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (Math.abs(area) < 1e-5) continue;

    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (minX > maxX || minY > maxY) continue;

    // Face normal in world space for crisp flat/cad shading.
    const ax = pos[i1 * 3] - pos[i0 * 3];
    const ay = pos[i1 * 3 + 1] - pos[i0 * 3 + 1];
    const az = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
    const bx = pos[i2 * 3] - pos[i0 * 3];
    const by = pos[i2 * 3 + 1] - pos[i0 * 3 + 1];
    const bz = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-9) continue;
    nx /= nLen; ny /= nLen; nz /= nLen;
    // Two-sided flip toward camera so thin faces never shade black.
    if (nx * CAM_DIR[0] + ny * CAM_DIR[1] + nz * CAM_DIR[2] < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }

    const key = Math.max(0, nx * KEY_L[0] + ny * KEY_L[1] + nz * KEY_L[2]);
    const fill = Math.max(0, nx * FILL_L[0] + ny * FILL_L[1] + nz * FILL_L[2]);
    const rim = Math.max(0, nx * RIM_L[0] + ny * RIM_L[1] + nz * RIM_L[2]);
    const spec = Math.max(0, nx * HALF_KEY[0] + ny * HALF_KEY[1] + nz * HALF_KEY[2]) ** 22;

    // Average linear vertex color of triangle.
    const rLin = (SRGB_TO_LIN[rgb[i0 * 3]] + SRGB_TO_LIN[rgb[i1 * 3]] + SRGB_TO_LIN[rgb[i2 * 3]]) / 3;
    const gLin = (SRGB_TO_LIN[rgb[i0 * 3 + 1]] + SRGB_TO_LIN[rgb[i1 * 3 + 1]] + SRGB_TO_LIN[rgb[i2 * 3 + 1]]) / 3;
    const bLin = (SRGB_TO_LIN[rgb[i0 * 3 + 2]] + SRGB_TO_LIN[rgb[i1 * 3 + 2]] + SRGB_TO_LIN[rgb[i2 * 3 + 2]]) / 3;

    const diffuse = 0.28 + 0.72 * key + 0.24 * fill + 0.14 * rim;
    const sat = Math.max(rLin, gLin, bLin) - Math.min(rLin, gLin, bLin);
    const specAmt = (sat < 0.08 ? 0.34 : 0.12) * spec;
    const tr = rLin * diffuse + specAmt;
    const tg = gLin * diffuse + specAmt;
    const tb = bLin * diffuse + specAmt;

    const invArea = 1 / area;
    const d0 = dArr[i0], d1 = dArr[i1], d2 = dArr[i2];
    const sign = area > 0 ? 1 : -1;

    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((x1 - x0) * (py - y0) - (y1 - y0) * (px - x0)) * sign;
        if (w0 < -1e-4) continue;
        const w1 = ((x2 - x1) * (py - y1) - (y2 - y1) * (px - x1)) * sign;
        if (w1 < -1e-4) continue;
        const w2 = ((x0 - x2) * (py - y2) - (y0 - y2) * (px - x2)) * sign;
        if (w2 < -1e-4) continue;

        const b0 = w1 * Math.abs(invArea);
        const b1 = w2 * Math.abs(invArea);
        const b2 = w0 * Math.abs(invArea);
        const depth = b0 * d0 + b1 * d1 + b2 * d2;
        const pIdx = y * W + x;
        if (depth > depthBuf[pIdx]) {
          depthBuf[pIdx] = depth;
          const cIdx = pIdx * 4;
          colorBuf[cIdx] = tr;
          colorBuf[cIdx + 1] = tg;
          colorBuf[cIdx + 2] = tb;
          colorBuf[cIdx + 3] = 1;
        }
      }
    }
  }

  // 2x2 box downsample with premultiplied-alpha averaging and ACES-like gentle tone roll-off.
  const out = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ci = ((y * SS + sy) * W + (x * SS + sx)) * 4;
          const sa = colorBuf[ci + 3];
          if (sa > 0) {
            r += colorBuf[ci];
            g += colorBuf[ci + 1];
            b += colorBuf[ci + 2];
            a += sa;
          }
        }
      }
      const oi = (y * SIZE + x) * 4;
      if (a > 0) {
        const inv = 1 / a;
        const tone = (v: number) => v / (1 + v * 0.25);
        out[oi] = linToSrgbByte(tone(r * inv));
        out[oi + 1] = linToSrgbByte(tone(g * inv));
        out[oi + 2] = linToSrgbByte(tone(b * inv));
        out[oi + 3] = Math.round((a / (SS * SS)) * 255);
      }
    }
  }
  return out;
}

function main() {
  const started = performance.now();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));

  const jobs: { dir: string; stem: string; meta: PartMeta }[] = [];
  const seen = new Set<string>();
  for (const [dir, table] of [['public/parts', own], ['public/lib', lib]] as const) {
    for (const [id, meta] of Object.entries(table)) {
      const stem = meta.mesh ?? id;
      if (seen.has(stem)) continue;
      seen.add(stem);
      jobs.push({ dir, stem, meta });
    }
  }

  let count = 0;
  let totalBytes = 0;
  for (const { dir, stem, meta } of jobs) {
    const binPath = path.join(dir, `${stem}.bin`);
    if (!fs.existsSync(binPath)) throw new Error(`Missing mesh file: ${binPath}`);
    const raw = fs.readFileSync(binPath);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    const pos = new Float32Array(ab, 0, meta.verts * 3);
    const idx = new Uint32Array(ab, meta.verts * 12, meta.tris * 3);
    const rgb = new Uint8Array(ab, meta.verts * 12 + meta.tris * 12, meta.verts * 3);

    const rgba = renderMeshThumb(pos, idx, rgb);
    let nonEmpty = 0;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0) nonEmpty++;
    if (nonEmpty < 20) throw new Error(`Thumbnail for ${stem} rendered nearly blank (${nonEmpty} px)`);

    const png = encodePngRgba(SIZE, SIZE, rgba);
    fs.writeFileSync(path.join(OUT_DIR, `${stem}.png`), png);
    totalBytes += png.length;
    count++;
  }

  const elapsed = ((performance.now() - started) / 1000).toFixed(2);
  console.log(`Built ${count} part thumbnails in ${OUT_DIR} (${(totalBytes / 1024 / 1024).toFixed(2)} MB total) in ${elapsed} s`);
}

main();
