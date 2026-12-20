'use strict';
/* Generates assets/icon.png (256) and tray icons (16/24/32) without external dependencies. */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'assets');
const STOPS = [[124, 92, 255], [232, 115, 90], [246, 193, 119], [124, 92, 255]];

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function gradient(angle) {
  const t = ((angle / (Math.PI * 2)) % 1 + 1) % 1 * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(t)), f = t - i;
  return STOPS[i].map((v, k) => v + (STOPS[i + 1][k] - v) * f);
}

function insideRounded(x, y, x0, y0, x1, y1, r) {
  const cx = Math.max(x0 + r, Math.min(x1 - r, x)), cy = Math.max(y0 + r, Math.min(y1 - r, y));
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

function draw(size) {
  const SS = 4; // supersampling
  const rgba = Buffer.alloc(size * size * 4);
  const small = size <= 32;
  const inset = size * (small ? 0.26 : 0.28), stroke = Math.max(1.4, size * (small ? 0.1 : 0.055));
  const dash = size * 0.11;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
          if (!insideRounded(px, py, 0, 0, size, size, size * 0.24)) continue;
          let c = gradient(Math.atan2(py - size / 2, px - size / 2) + Math.PI / 2);
          // dashed selection frame in white
          const x0 = inset, y0 = inset * 1.08, x1 = size - inset, y1 = size - inset * 1.08;
          const onOuter = px >= x0 && px <= x1 && py >= y0 && py <= y1;
          const onInner = px >= x0 + stroke && px <= x1 - stroke && py >= y0 + stroke && py <= y1 - stroke;
          if (onOuter && !onInner) {
            const along = (py < y0 + stroke || py > y1 - stroke) ? px - x0 : py - y0;
            if (small || Math.floor(along / dash) % 2 === 0) c = [255, 255, 255];
          }
          r += c[0]; g += c[1]; b += c[2]; a += 255;
        }
      }
      const n = SS * SS, cov = a / 255;
      const i = (y * size + x) * 4;
      if (cov) { rgba[i] = r / cov; rgba[i + 1] = g / cov; rgba[i + 2] = b / cov; }
      rgba[i + 3] = a / n;
    }
  }
  return encodePng(size, rgba);
}

fs.mkdirSync(OUT, { recursive: true });
for (const [name, size] of [['icon.png', 256], ['tray.png', 16], ['tray@1.5x.png', 24], ['tray@2x.png', 32]]) {
  fs.writeFileSync(path.join(OUT, name), draw(size));
  console.log('wrote', name);
}
