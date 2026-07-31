/**
 * Generates the two binary assets the app needs, so nothing has to be downloaded and
 * the repo stays self-contained:
 *   assets/icon.png              256x256 app + toast icon
 *   src/renderer/public/chime.wav  short end-of-block chime
 *
 * Run with: node scripts/gen-assets.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- PNG ---------------- */

function crc32(buf) {
  let c;
  const table = crc32.table ?? (crc32.table = Array.from({ length: 256 }, (_, n) => {
    c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  }));
  let crc = 0xffffffff;
  for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Supersampled 4x then box-filtered down, which is enough anti-aliasing here. */
function renderIcon(size) {
  const ss = 4;
  const N = size * ss;
  const acc = Buffer.alloc(N * N * 4);
  const cx = N / 2;
  const cy = N / 2;
  const radius = N * 0.46;
  const ringOuter = N * 0.30;
  const ringInner = N * 0.245;
  const red = [0xe5, 0x48, 0x4d];

  const set = (x, y, [r, g, b], a) => {
    const i = (y * N + x) * 4;
    acc[i] = r;
    acc[i + 1] = g;
    acc[i + 2] = b;
    acc[i + 3] = a;
  };

  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d > radius) continue;
      set(x, y, red, 255);
    }
  }
  // White clock ring.
  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= ringOuter && d >= ringInner) set(x, y, [255, 255, 255], 255);
    }
  }
  // Hands: 12 o'clock and 4 o'clock.
  const hand = (angle, length, width) => {
    const ax = Math.sin(angle);
    const ay = -Math.cos(angle);
    for (let t = 0; t < length; t += 0.5) {
      for (let w = -width; w <= width; w += 0.5) {
        const px = Math.round(cx + ax * t - ay * w);
        const py = Math.round(cy + ay * t + ax * w);
        if (px >= 0 && py >= 0 && px < N && py < N) set(px, py, [255, 255, 255], 255);
      }
    }
  };
  hand(0, ringInner * 0.82, N * 0.012);
  hand(Math.PI * (2 / 3), ringInner * 0.6, N * 0.012);

  // Downsample.
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const i = ((y * ss + sy) * N + (x * ss + sx)) * 4;
          const alpha = acc[i + 3];
          r += acc[i] * alpha;
          g += acc[i + 1] * alpha;
          b += acc[i + 2] * alpha;
          a += alpha;
        }
      }
      const o = (y * size + x) * 4;
      if (a === 0) continue;
      out[o] = Math.round(r / a);
      out[o + 1] = Math.round(g / a);
      out[o + 2] = Math.round(b / a);
      out[o + 3] = Math.round(a / (ss * ss));
    }
  }
  return encodePng(size, size, out);
}

/* ---------------- ICO ---------------- */

/**
 * Builds a multi-size .ico from PNG entries (Vista+ reads PNG-compressed entries).
 * We generate this ourselves because electron-builder's PNG->ICO converter is a WASM
 * tool that fails with "could not allocate memory" on this machine.
 */
function encodeIco(sizes) {
  const images = sizes.map((s) => ({ size: s, png: renderIcon(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  let offset = 6 + images.length * 16;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.size >= 256 ? 0 : img.size; // 0 means 256
    e[1] = img.size >= 256 ? 0 : img.size;
    e[2] = 0; // palette size
    e[3] = 0; // reserved
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(img.png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += img.png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

/* ---------------- WAV ---------------- */

/** Two struck bell tones with exponential decay — short, soft, not alarming. */
function renderChime() {
  const rate = 44100;
  const duration = 1.6;
  const n = Math.floor(rate * duration);
  const samples = new Float32Array(n);

  const strike = (startSec, freq, gain, decay) => {
    const start = Math.floor(startSec * rate);
    for (let i = start; i < n; i += 1) {
      const t = (i - start) / rate;
      const env = Math.exp(-t * decay);
      if (env < 1e-4) break;
      // Fundamental plus two inharmonic partials gives it a bell-like timbre.
      const v =
        Math.sin(2 * Math.PI * freq * t) * 1.0 +
        Math.sin(2 * Math.PI * freq * 2.01 * t) * 0.34 +
        Math.sin(2 * Math.PI * freq * 2.98 * t) * 0.16;
      samples[i] += v * env * gain;
    }
  };

  strike(0.0, 880, 0.5, 4.2); // A5
  strike(0.16, 1174.66, 0.42, 4.6); // D6

  // Short fade-out so the tail cannot click.
  const fade = Math.floor(rate * 0.05);
  for (let i = 0; i < fade; i += 1) samples[n - 1 - i] *= i / fade;

  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) {
    const clipped = Math.max(-1, Math.min(1, samples[i]));
    data.writeInt16LE(Math.round(clipped * 32767 * 0.9), i * 2);
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // format: PCM
  header.writeUInt16LE(1, 22); // channels: mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/* ---------------- write ---------------- */

fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
fs.mkdirSync(path.join(root, 'src/renderer/public'), { recursive: true });

const iconPath = path.join(root, 'assets/icon.png');
fs.writeFileSync(iconPath, renderIcon(256));
console.log(`wrote ${iconPath}`);

const icoPath = path.join(root, 'assets/icon.ico');
fs.writeFileSync(icoPath, encodeIco([16, 24, 32, 48, 64, 128, 256]));
console.log(`wrote ${icoPath}`);

const chimePath = path.join(root, 'src/renderer/public/chime.wav');
fs.writeFileSync(chimePath, renderChime());
console.log(`wrote ${chimePath}`);
