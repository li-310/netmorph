import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

const ACTIVE_BG = [37, 99, 235];
const INACTIVE_BG = [100, 116, 139];
const ACTIVE_DOT = [34, 197, 94];

function insideRoundedRect(x, y, r) {
  if (x < 0 || x > 1 || y < 0 || y > 1) return false;
  const dx = x < r ? r - x : x > 1 - r ? x - (1 - r) : 0;
  const dy = y < r ? r - y : y > 1 - r ? y - (1 - r) : 0;
  return dx * dx + dy * dy <= r * r;
}

function insideArrow(x, y) {
  if (y >= 0.32 && y <= 0.42 && x >= 0.2 && x <= 0.7) return true;
  if (x >= 0.6 && x <= 0.82) {
    const half = 0.17 * ((0.82 - x) / 0.22);
    if (Math.abs(y - 0.37) <= half) return true;
  }
  if (y >= 0.58 && y <= 0.68 && x >= 0.3 && x <= 0.8) return true;
  if (x >= 0.18 && x <= 0.4) {
    const half = 0.17 * ((x - 0.18) / 0.22);
    if (Math.abs(y - 0.63) <= half) return true;
  }
  return false;
}

function insideStatusDot(x, y) {
  const dx = x - 0.78;
  const dy = y - 0.78;
  return dx * dx + dy * dy <= 0.15 * 0.15;
}

export function renderIconPng(size, active = true) {
  const rgba = new Uint8Array(size * size * 4);
  const SS = 3;
  const radius = 0.22;
  const bg = active ? ACTIVE_BG : INACTIVE_BG;
  const arrow = active ? [255, 255, 255] : [226, 232, 240];
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let inside = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;
          if (!insideRoundedRect(x, y, radius)) continue;
          inside++;
          let c = bg;
          if (active && insideStatusDot(x, y)) c = ACTIVE_DOT;
          else if (insideArrow(x, y)) c = arrow;
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const total = SS * SS;
      const idx = (py * size + px) * 4;
      if (inside === 0) continue;
      rgba[idx] = Math.round(r / inside);
      rgba[idx + 1] = Math.round(g / inside);
      rgba[idx + 2] = Math.round(b / inside);
      rgba[idx + 3] = Math.round((inside / total) * 255);
    }
  }
  return encodePng(size, size, rgba);
}
