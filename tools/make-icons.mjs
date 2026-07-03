// Generates the PWA icons without any dependencies.
// Usage: node tools/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(OUT, { recursive: true });

/* ------------------------- PNG encoding ------------------------- */

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodePNG(pixels, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* -------------------- signed distance shapes -------------------- */

// distance from point to a capsule (segment with radius)
function capsule(px, py, ax, ay, bx, by, r) {
  const abx = bx - ax, aby = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / (abx * abx + aby * aby || 1)));
  const dx = px - (ax + abx * t), dy = py - (ay + aby * t);
  return Math.hypot(dx, dy) - r;
}

function ellipse(px, py, cx, cy, rx, ry) {
  const dx = (px - cx) / rx, dy = (py - cy) / ry;
  return (Math.hypot(dx, dy) - 1) * Math.min(rx, ry);
}

/* --------------------------- the icon --------------------------- */

const INK = [0x1b, 0x1b, 0x20];
const ACCENT = [0xff, 0x4f, 0x30];
const PAPER = [0xf7, 0xf2, 0xe9];

// helicopter silhouette distance, in 512-space coordinates
function heliDist(x, y) {
  const shapes = [
    ellipse(x, y, 276, 300, 100, 74),                 // body
    capsule(x, y, 128, 282, 220, 294, 16),            // tail boom
    capsule(x, y, 126, 238, 126, 284, 12),            // tail fin
    capsule(x, y, 262, 208, 262, 232, 9),             // mast
    capsule(x, y, 118, 196, 406, 196, 11),            // rotor
    capsule(x, y, 224, 366, 218, 398, 8),             // strut L
    capsule(x, y, 300, 366, 306, 398, 8),             // strut R
    capsule(x, y, 178, 402, 352, 402, 9),             // skid
  ];
  return Math.min(...shapes);
}

// cockpit window, cut out of the body in paper color
function windowDist(x, y) {
  return ellipse(x, y, 318, 286, 30, 25);
}

function renderIcon(size, { pad = 0 } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const scale = (512 - pad * 2) / 512;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // map to 512 design space, honoring the maskable safe zone padding
      const u = ((x + 0.5) * 512 / size - 256) / scale + 256;
      const v = ((y + 0.5) * 512 / size - 256) / scale + 256;
      const aa = (512 / size) / scale; // ~1 design px of anti-aliasing
      const heli = Math.max(0, Math.min(1, 0.5 - heliDist(u, v) / aa));
      const win = Math.max(0, Math.min(1, 0.5 - windowDist(u, v) / aa));
      let c = INK;
      if (heli > 0) c = mix(INK, ACCENT, heli);
      if (win > 0) c = mix(c, PAPER, win);
      const i = (y * size + x) * 4;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    }
  }
  return encodePNG(px, size);
}

function mix(a, b, t) {
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));
}

writeFileSync(join(OUT, 'icon-512.png'), renderIcon(512));
writeFileSync(join(OUT, 'icon-192.png'), renderIcon(192));
writeFileSync(join(OUT, 'icon-maskable-512.png'), renderIcon(512, { pad: 60 }));
writeFileSync(join(OUT, 'apple-touch-icon.png'), renderIcon(180));
console.log('icons written to', OUT);
