// Generates the PWA icons (PNG) with no image tooling: `npm run icons`.
// Draws a simple parcel/box glyph on the brand color.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BRAND = [0x1f, 0x4e, 0x79];
const WHITE = [0xff, 0xff, 0xff];
const ACCENT = [0xf2, 0xa9, 0x00];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x / size, y / size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Glyph in unit space [0,1]; `scale` shrinks it toward the centre (maskable safe zone).
function glyph(u, v, scale) {
  const x = (u - 0.5) / scale + 0.5;
  const y = (v - 0.5) / scale + 0.5;
  const inBox = x > 0.22 && x < 0.78 && y > 0.3 && y < 0.78;
  if (!inBox) return null;
  const lid = y < 0.42;
  const tape = x > 0.45 && x < 0.55;
  if (tape) return ACCENT;
  if (lid && (y > 0.4 || x < 0.24 || x > 0.76 || y < 0.32)) return BRAND;
  return WHITE;
}

function roundedIcon(radius, scale, fullBleed) {
  return (u, v) => {
    const g = glyph(u, v, scale);
    if (!fullBleed) {
      const dx = Math.max(radius - u, 0, u - (1 - radius));
      const dy = Math.max(radius - v, 0, v - (1 - radius));
      if (dx * dx + dy * dy > radius * radius) return [0, 0, 0, 0];
    }
    return [...(g ?? BRAND), 255];
  };
}

mkdirSync('public/icons', { recursive: true });
writeFileSync('public/icons/icon-192.png', png(192, roundedIcon(0.18, 1, false)));
writeFileSync('public/icons/icon-512.png', png(512, roundedIcon(0.18, 1, false)));
writeFileSync('public/icons/icon-maskable-512.png', png(512, roundedIcon(0, 0.7, true)));
writeFileSync('public/icons/apple-touch-icon.png', png(180, roundedIcon(0, 0.85, true)));
console.log('icons written to public/icons');
