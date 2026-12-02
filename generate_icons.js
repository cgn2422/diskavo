import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

function setPx(buf, w, h, x, y, r, g, b, a) {
  const ix = Math.round(x), iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= w || iy >= h) return;
  const rowSize = 1 + w * 4;
  const off = iy * rowSize + 1 + ix * 4;
  const oa = a / 255;
  const da = buf[off + 3] / 255;
  const outA = oa + da * (1 - oa);
  if (outA <= 0) return;
  buf[off] = Math.round((r * oa + buf[off] * da * (1 - oa)) / outA);
  buf[off + 1] = Math.round((g * oa + buf[off + 1] * da * (1 - oa)) / outA);
  buf[off + 2] = Math.round((b * oa + buf[off + 2] * da * (1 - oa)) / outA);
  buf[off + 3] = Math.round(outA * 255);
}

function insideRoundRect(x, y, w, h, rx, ry, r) {
  // rounded rect centered? we use absolute coords with radius r
  const x0 = rx, y0 = ry, x1 = rx + w, y1 = ry + h;
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = x < x0 + r ? x0 + r : x > x1 - r ? x1 - r : x;
  const cy = y < y0 + r ? y0 + r : y > y1 - r ? y1 - r : y;
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

function drawIcon(size) {
  const w = size, h = size;
  const rowSize = 1 + w * 4;
  const raw = Buffer.alloc(rowSize * h);
  for (let y = 0; y < h; y++) raw[y * rowSize] = 0;

  const s = size / 512;
  const pad = 32 * s;
  const bx = pad, by = pad, bw = size - pad * 2, bh = size - pad * 2, br = 112 * s;

  // background rounded rect with diagonal gradient
  for (let y = Math.floor(by); y < Math.ceil(by + bh); y++) {
    for (let x = Math.floor(bx); x < Math.ceil(bx + bw); x++) {
      if (!insideRoundRect(x + 0.5, y + 0.5, bw, bh, bx, by, br)) continue;
      const t = clamp(((x - bx) / bw + (y - by) / bh) / 2, 0, 1);
      const r = Math.round(lerp(0x1A, 0x12, t));
      const g = Math.round(lerp(0x73, 0xB8, t));
      const b = Math.round(lerp(0xE8, 0x86, t));
      setPx(raw, w, h, x, y, r, g, b, 255);
    }
  }

  function fillEllipse(cx, cy, rx, ry, cr, cg, cb, ca) {
    const x0 = Math.floor(cx - rx - 1), x1 = Math.ceil(cx + rx + 1);
    const y0 = Math.floor(cy - ry - 1), y1 = Math.ceil(cy + ry + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) setPx(raw, w, h, x, y, cr, cg, cb, ca);
    }
  }
  function fillEllipseBand(cx, cy, rx, ry, topY, botY, cr, cg, cb, ca) {
    const x0 = Math.floor(cx - rx - 1), x1 = Math.ceil(cx + rx + 1);
    const y0 = Math.floor(topY), y1 = Math.ceil(botY + ry + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (y < topY || y > botY) {
        // only inside ellipse caps
      }
      const dx = (x + 0.5 - cx) / rx;
      const inMid = y >= topY && y <= botY && Math.abs(dx) <= 1;
      const dyT = (y + 0.5 - topY) / ry, dyB = (y + 0.5 - botY) / ry;
      const inTop = dx * dx + dyT * dyT <= 1;
      const inBot = dx * dx + dyB * dyB <= 1;
      if (inMid || inTop || inBot) setPx(raw, w, h, x, y, cr, cg, cb, ca);
    }
  }

  const cx = 256 * s;
  // disks (stack)
  fillEllipseBand(cx, 205 * s, 150 * s, 48 * s, 205 * s, 275 * s, 255, 255, 255, Math.round(0.92 * 255));
  fillEllipseBand(cx, 275 * s, 150 * s, 48 * s, 275 * s, 345 * s, 255, 255, 255, Math.round(0.84 * 255));
  fillEllipse(cx, 205 * s, 150 * s, 48 * s, 255, 255, 255, 250);
  // top rim highlight
  for (let a = 0; a < Math.PI * 2; a += 0.002) {
    const x = cx + Math.cos(a) * 150 * s;
    const y = 205 * s + Math.sin(a) * 48 * s;
    setPx(raw, w, h, x, y, 255, 255, 255, 140);
  }

  // sparkles
  function drawStar(sx, sy, outer, inner, points, cr, cg, cb, ca) {
    for (let y = Math.floor(sy - outer - 1); y <= Math.ceil(sy + outer + 1); y++) {
      for (let x = Math.floor(sx - outer - 1); x <= Math.ceil(sx + outer + 1); x++) {
        let dx = x + 0.5 - sx, dy = y + 0.5 - sy;
        let ang = Math.atan2(dy, dx);
        let dist = Math.sqrt(dx * dx + dy * dy);
        let k = (Math.cos(points * ang) + 1) / 2;
        let r = lerp(inner, outer, Math.pow(k, 1.4));
        if (dist <= r) setPx(raw, w, h, x, y, cr, cg, cb, ca);
      }
    }
  }
  drawStar(372 * s, 156 * s, 40 * s, 12 * s, 4, 255, 255, 255, 255);
  drawStar(418 * s, 208 * s, 24 * s, 7 * s, 4, 255, 255, 255, 230);

  return raw;
}

function crc32(buf) {
  let table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c;
  }
  let crc = 0 ^ (-1);
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xFF];
  return (crc ^ (-1)) >>> 0;
}

function makeChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return chunk;
}

function createPng(size) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(6, 9);
  ihdr.writeUInt8(0, 10);
  ihdr.writeUInt8(0, 11);
  ihdr.writeUInt8(0, 12);
  const raw = drawIcon(size);
  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([signature, makeChunk('IHDR', ihdr), makeChunk('IDAT', compressed), makeChunk('IEND', Buffer.alloc(0))]);
}

function createIco(png32, png128) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(2, 4);
  const offset0 = 6 + 32;
  const offset1 = offset0 + png32.length;
  const entry0 = Buffer.alloc(16);
  entry0.writeUInt8(32, 0); entry0.writeUInt8(32, 1); entry0.writeUInt8(0, 2); entry0.writeUInt8(0, 3);
  entry0.writeUInt16LE(1, 4); entry0.writeUInt16LE(32, 6); entry0.writeUInt32LE(png32.length, 8); entry0.writeUInt32LE(offset0, 12);
  const entry1 = Buffer.alloc(16);
  entry1.writeUInt8(128, 0); entry1.writeUInt8(128, 1); entry1.writeUInt8(0, 2); entry1.writeUInt8(0, 3);
  entry1.writeUInt16LE(1, 4); entry1.writeUInt16LE(32, 6); entry1.writeUInt32LE(png128.length, 8); entry1.writeUInt32LE(offset1, 12);
  return Buffer.concat([header, entry0, entry1, png32, png128]);
}

const iconsDir = path.resolve('src-tauri', 'icons');
if (!fs.existsSync(iconsDir)) fs.mkdirSync(iconsDir, { recursive: true });
const png32 = createPng(32);
const png128 = createPng(128);
const png256 = createPng(256);
fs.writeFileSync(path.join(iconsDir, '32x32.png'), png32);
fs.writeFileSync(path.join(iconsDir, '128x128.png'), png128);
fs.writeFileSync(path.join(iconsDir, '128x128@2x.png'), png256);
fs.writeFileSync(path.join(iconsDir, 'icon.png'), png256);
fs.writeFileSync(path.join(iconsDir, 'icon.ico'), createIco(png32, png128));
fs.writeFileSync(path.join(iconsDir, 'icon.icns'), png256);
console.log('Icons generated successfully in', iconsDir);
