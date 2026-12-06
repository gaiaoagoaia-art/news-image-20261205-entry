// news-image-20261205-entry — deterministic procedural broadsheet renderer.
// Node stdlib only. Hand-rolled PNG encoder. One seeded PRNG, fixed order.
// Writes entry.png ONLY to MAKEFUN_OUTPUT_DIR.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// ---------- seeded PRNG (mulberry32), single instance, fixed consumption ----------
let _s = 20261205 >>> 0;
function rnd() {
  _s |= 0; _s = (_s + 0x6D2B79F5) | 0;
  let t = Math.imul(_s ^ (_s >>> 15), 1 | _s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function rr(a, b) { return a + rnd() * (b - a); }
function ri(a, b) { return Math.floor(rr(a, b + 1)); }

// ---------- CRC32 ----------
const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function encodePNG(w, h, rgb) {
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0;
    rgb.copy(raw, y * (1 + w * 3) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- canvas (rendered at 2x, box-downsampled: natural anti-aliasing) ----------
const W = 1024, H = 1024, SS = 4, W2 = W * SS, H2 = H * SS;
const px = Buffer.alloc(W2 * H2 * 3, 255);
function C(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}
const INK = C('#1a1a1a'), RED = C('#b02020'), BLUE = C('#1d3f6e'), GREY = C('#5a5a5a');
const LGREY = C('#8a8a8a'), PAPER = C('#ffffff'), CREAM = C('#f7f3ea');
function setPix(x, y, c) {
  x = Math.round(x * SS); y = Math.round(y * SS);
  if (x < 0 || y < 0 || x >= W2 || y >= H2) return;
  const i = (y * W2 + x) * 3;
  px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
}
function fillRect(x, y, w, h, c) {
  x = Math.round(x * SS); y = Math.round(y * SS); w = Math.round(w * SS); h = Math.round(h * SS);
  for (let yy = Math.max(0, y); yy < Math.min(H2, y + h); yy++) {
    let i = (yy * W2 + Math.max(0, x)) * 3;
    const xe = Math.min(W2, x + w);
    for (let xx = Math.max(0, x); xx < xe; xx++) { px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; i += 3; }
  }
}
function hline(x0, x1, y, c) { fillRect(Math.min(x0, x1), y, Math.abs(x1 - x0), 1, c); }
function vline(x, y0, y1, c) { fillRect(x, Math.min(y0, y1), 1, Math.abs(y1 - y0), c); }
// scanline polygon fill (points in layout space, scaled internally)
function fillPoly(ptsIn, c) {
  const pts = ptsIn.map(p => [p[0] * SS, p[1] * SS]);
  let minY = 1e9, maxY = -1e9;
  for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  minY = Math.max(0, Math.floor(minY)); maxY = Math.min(H2 - 1, Math.ceil(maxY));
  for (let y = minY; y <= maxY; y++) {
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
        xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
      }
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k])), x1 = Math.min(W2 - 1, Math.floor(xs[k + 1]));
      for (let x = x0; x <= x1; x++) {
        const i = (y * W2 + x) * 3;
        px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
      }
    }
  }
}
function thickLine(x0, y0, x1, y1, w, c) {
  x0 *= SS; y0 *= SS; x1 *= SS; y1 *= SS; w *= SS;
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len * w / 2, ny = dx / len * w / 2;
  fillPoly([[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]].map(p => [p[0] / SS, p[1] / SS]), c);
}
function setPixRaw(x, y, c) {
  if (x < 0 || y < 0 || x >= W2 || y >= H2) return;
  const i = (y * W2 + x) * 3;
  px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
}
function fillCircle(cx, cy, r, c) {
  cx = Math.round(cx * SS); cy = Math.round(cy * SS); r = Math.round(r * SS);
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    const dy = y - cy, dx = Math.sqrt(Math.max(0, r * r - dy * dy));
    for (let x = Math.floor(cx - dx); x <= Math.ceil(cx + dx); x++) setPixRaw(x, y, c);
  }
}
function ring(cx, cy, r, w, c) {
  for (let a = 0; a < 360; a += 2) {
    const t = a * Math.PI / 180;
    thickLine(cx + Math.cos(t) * (r - w / 2), cy + Math.sin(t) * (r - w / 2),
      cx + Math.cos(t + 0.05) * (r - w / 2), cy + Math.sin(t + 0.05) * (r - w / 2), w, c);
  }
}
function ellipse(cx, cy, rx, ry, c) {
  cx = Math.round(cx * SS); cy = Math.round(cy * SS); rx = Math.round(rx * SS); ry = Math.round(ry * SS);
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    const dy = (y - cy) / ry; if (Math.abs(dy) > 1) continue;
    const dx = rx * Math.sqrt(1 - dy * dy);
    for (let x = Math.floor(cx - dx); x <= Math.ceil(cx + dx); x++) setPixRaw(x, y, c);
  }
}

// ---------- hand-drawn serif stroke font ----------
// Glyphs are polylines on a 0..6 (x) by 0..10 (y) grid; y=0 cap top, y=7 baseline,
// y=10 descender bottom, x-height top at y=2.5. Authored here, in this file.
const G = {
  'A': [[[0, 7], [3, 0], [6, 7]], [[1.5, 4.5], [4.5, 4.5]]],
  'B': [[[0, 0], [0, 7]], [[0, 0], [4, 0], [5.5, 1.5], [4, 3], [0, 3]], [[0, 3.5], [4, 3.5], [5.5, 5], [4, 7], [0, 7]]],
  'C': [[[6, 1.5], [4, 0], [1, 0], [0, 2], [0, 5], [1, 7], [4, 7], [6, 5.5]]],
  'D': [[[0, 0], [0, 7]], [[0, 0], [4, 0], [6, 2], [6, 5], [4, 7], [0, 7]]],
  'E': [[[0, 0], [0, 7]], [[0, 0], [5, 0]], [[0, 3.5], [4, 3.5]], [[0, 7], [5, 7]]],
  'F': [[[0, 0], [0, 7]], [[0, 0], [5, 0]], [[0, 3.5], [4, 3.5]]],
  'G': [[[6, 1.5], [4, 0], [1, 0], [0, 2], [0, 5], [1, 7], [4, 7], [6, 5], [6, 3.5], [3.5, 3.5]]],
  'H': [[[0, 0], [0, 7]], [[6, 0], [6, 7]], [[0, 3.5], [6, 3.5]]],
  'I': [[[1.5, 0], [4.5, 0]], [[3, 0], [3, 7]], [[1.5, 7], [4.5, 7]]],
  'J': [[[6, 0], [6, 5], [4, 7], [1, 7], [0, 5]]],
  'K': [[[0, 0], [0, 7]], [[5, 0], [0.5, 3.5], [5, 7]]],
  'L': [[[0, 0], [0, 7]], [[0, 7], [5, 7]]],
  'M': [[[0, 7], [0, 0], [3, 4], [6, 0], [6, 7]]],
  'N': [[[0, 7], [0, 0], [6, 7], [6, 0]]],
  'O': [[[1.5, 0], [4.5, 0], [6, 2], [6, 5], [4.5, 7], [1.5, 7], [0, 5], [0, 2], [1.5, 0]]],
  'P': [[[0, 0], [0, 7]], [[0, 0], [4, 0], [6, 1.5], [4, 3.5], [0, 3.5]]],
  'Q': [[[1.5, 0], [4.5, 0], [6, 2], [6, 5], [4.5, 7], [1.5, 7], [0, 5], [0, 2], [1.5, 0]], [[3.5, 5], [6, 7.5]]],
  'R': [[[0, 0], [0, 7]], [[0, 0], [4, 0], [6, 1.5], [4, 3.5], [0, 3.5]], [[2, 3.5], [6, 7]]],
  'S': [[[5, 1.2], [4, 0.3], [2.5, 0], [1, 0.4], [0, 1.8], [0.6, 3.2], [2, 3.8], [4, 4.2], [5.4, 4.8], [6, 5.6], [5, 6.8], [3.5, 7], [2, 6.9], [0.6, 6.2]]],
  'T': [[[0, 0], [6, 0]], [[3, 0], [3, 7]]],
  'U': [[[0, 0], [0, 5], [1.5, 7], [4.5, 7], [6, 5], [6, 0]]],
  'V': [[[0, 0], [3, 7], [6, 0]]],
  'W': [[[0, 0], [1.5, 7], [3, 3.5], [4.5, 7], [6, 0]]],
  'X': [[[0, 0], [6, 7]], [[6, 0], [0, 7]]],
  'Y': [[[0, 0], [3, 3.5], [6, 0]], [[3, 3.5], [3, 7]]],
  'Z': [[[0, 0], [6, 0], [0, 7], [6, 7]]],
  'a': [[[5, 2.5], [5, 7]], [[5, 4.5], [3, 2.5], [1, 3], [0.5, 4.5], [1, 6], [3, 7], [5, 6.5]]],
  'á': [[[5, 2.5], [5, 7]], [[5, 4.5], [3, 2.5], [1, 3], [0.5, 4.5], [1, 6], [3, 7], [5, 6.5]], [[4.2, 0.3], [3, 1.8]]],
  'b': [[[0, 0], [0, 7]], [[0, 4.5], [2, 2.5], [4.5, 3.5], [5, 5], [4, 7], [1.5, 7], [0, 5.5]]],
  'c': [[[5, 3], [3, 2.5], [1, 3], [0.5, 4.5], [1, 6.5], [3, 7], [5, 6]]],
  'd': [[[6, 0], [6, 7]], [[6, 4.5], [4, 2.5], [1.5, 3.5], [0.5, 5], [1, 7], [4, 7], [6, 5.5]]],
  'e': [[[5, 5], [4, 2.5], [2, 2.5], [0.5, 4], [0.5, 5.5], [2, 7], [4, 7], [5, 6]], [[0.5, 4.5], [5, 4.5]]],
  'f': [[[4, 0], [2, 0.5], [1, 2], [1, 7]], [[1, 3.5], [4, 3.5]]],
  'g': [[[5, 3], [3, 2.5], [1, 3], [0.5, 4.5], [1, 6], [3, 7], [5, 6.5]], [[5, 6], [5, 9], [3, 10], [1, 9.5], [0.5, 8]]],
  'h': [[[0, 0], [0, 7]], [[0, 4], [2, 2.5], [4, 3], [5, 4.5], [5, 7]]],
  'i': [[[3, 2.5], [3, 7]], [[2.8, 0.8], [3.2, 0.8]]],
  'j': [[[4, 2.5], [4, 8], [3, 10], [1.5, 10]], [[3.8, 0.8], [4.2, 0.8]]],
  'k': [[[0, 0], [0, 7]], [[4.5, 2.5], [1, 4.5], [4.5, 7]]],
  'l': [[[3, 0], [3, 7]]],
  'm': [[[0, 7], [0, 2.5], [1, 2.5], [2, 3], [2, 7]], [[2, 3], [3.5, 2.5], [4.5, 2.5], [4.5, 7]], [[4.5, 3], [5.2, 2.5], [6, 3], [6, 7]]],
  'n': [[[0, 7], [0, 2.5], [1.5, 2.5], [3.5, 2.5], [4.5, 4], [4.5, 7]]],
  'o': [[[1.5, 2.5], [3.5, 2.5], [5, 4], [5, 5.5], [3.5, 7], [1.5, 7], [0.5, 5.5], [0.5, 4], [1.5, 2.5]]],
  'p': [[[0, 2.5], [0, 10]], [[0, 4.5], [2, 2.5], [4.5, 3.5], [5, 5], [4, 7], [1.5, 7], [0, 5.5]]],
  'q': [[[6, 2.5], [6, 10]], [[6, 4.5], [4, 2.5], [1.5, 3.5], [0.5, 5], [1, 7], [4, 7], [6, 5.5]]],
  'r': [[[0, 7], [0, 2.5]], [[0, 3.5], [2, 2.5], [4, 3]]],
  's': [[[4, 3], [2.5, 2.5], [1, 3], [0.5, 4], [1.5, 5], [3, 5.5], [4.5, 6], [4, 6.5], [2.5, 7], [1, 6.5]]],
  't': [[[2.5, 1.5], [2, 2], [2, 7], [3.5, 7]], [[1, 2.5], [4.5, 2.5]]],
  'u': [[[0, 2.5], [0, 5.5], [1.5, 7], [3.5, 7], [5, 5.5], [5, 2.5]]],
  'v': [[[0, 2.5], [2.5, 7], [5, 2.5]]],
  'w': [[[0, 2.5], [1.5, 7], [3, 4.5], [4.5, 7], [6, 2.5]]],
  'x': [[[0, 2.5], [5, 7]], [[5, 2.5], [0, 7]]],
  'y': [[[0, 2.5], [2.5, 7], [5, 2.5]], [[2.5, 7], [2.5, 9.5], [1, 10]]],
  'z': [[[0, 2.5], [5, 2.5], [0, 7], [5, 7]]],
  '0': [[[1.5, 0], [4.5, 0], [6, 2], [6, 5], [4.5, 7], [1.5, 7], [0, 5], [0, 2], [1.5, 0]]],
  '1': [[[1, 1], [3, 0], [3, 7]], [[1.5, 7], [4.5, 7]]],
  '2': [[[0.5, 1.5], [2, 0], [4.5, 0.5], [5, 2], [3, 4], [0.5, 7], [5.5, 7]]],
  '3': [[[0.5, 1], [2, 0], [4, 0.5], [5, 2], [3.5, 3.5], [5, 5], [4, 7], [2, 7], [0.5, 6]]],
  '4': [[[4, 0], [0, 4.5], [5, 4.5]], [[4, 0], [4, 7]]],
  '5': [[[5, 0], [0.5, 0], [0.5, 3.5], [3, 3.5], [5, 5], [4, 7], [1.5, 7], [0.5, 6]]],
  '6': [[[5, 1], [3, 0], [1, 1], [0, 3], [0, 5], [1, 7], [3.5, 7], [5, 5.5], [4, 3.5], [2, 3.5]]],
  '7': [[[0, 0], [6, 0], [3, 7]]],
  '8': [[[2, 0], [4, 0], [5, 1.5], [4, 3.5], [2, 3.5], [1, 1.5], [2, 0]], [[1, 3.5], [2, 3.5], [4, 3.5], [5, 5], [4, 7], [2, 7], [1, 5], [1, 3.5]]],
  '9': [[[1, 6], [3, 7], [5, 6], [6, 4], [6, 2], [5, 0], [2.5, 0], [1, 1.5], [2, 3.5], [4, 3.5]]],
  '.': [[[2.8, 6.8], [3.2, 6.8]]],
  ',': [[[3, 6.8], [3.2, 6.8]], [[3, 7], [2, 9]]],
  ':': [[[2.8, 2.8], [3.2, 2.8]], [[2.8, 6.8], [3.2, 6.8]]],
  ';': [[[2.8, 2.8], [3.2, 2.8]], [[3, 6.8], [3.2, 6.8]], [[3, 7], [2, 9]]],
  "'": [[[3, 0.5], [2.5, 2.5]]],
  '\u2019': [[[3, 0.5], [2.5, 2.5]]],
  '"': [[[1.5, 0.5], [1, 2.5]], [[4, 0.5], [3.5, 2.5]]],
  '\u201c': [[[1.5, 0.5], [1, 2.5]], [[4, 0.5], [3.5, 2.5]]],
  '\u201d': [[[1.5, 0.5], [1, 2.5]], [[4, 0.5], [3.5, 2.5]]],
  '-': [[[0.5, 4], [5.5, 4]]],
  '\u2013': [[[0.5, 4], [5.5, 4]]],
  '\u2014': [[[0, 4], [6, 4]]],
  '(': [[[3, 0], [1.5, 2], [1.5, 5], [3, 7]]],
  ')': [[[3, 0], [4.5, 2], [4.5, 5], [3, 7]]],
  '/': [[[5, 0], [1, 7]]],
  '%': [[[5, 0], [1, 7]], [[0.5, 1], [2, 1], [2, 2.5], [0.5, 2.5], [0.5, 1]], [[4, 4.5], [5.5, 4.5], [5.5, 6], [4, 6], [4, 4.5]]],
  '+': [[[3, 1.5], [3, 5.5]], [[1, 3.5], [5, 3.5]]],
  '=': [[[0.5, 2.5], [5.5, 2.5]], [[0.5, 5], [5.5, 5]]],
  '&': [[[4, 0], [2, 1], [1, 3], [2, 4.5], [4, 4.5], [5, 3], [4, 2], [1, 6], [3, 7], [5, 6.5]]],
  '!': [[[3, 0], [3, 5]], [[2.8, 6.8], [3.2, 6.8]]],
  '?': [[[1, 1], [3, 0], [5, 1], [4.5, 3], [3, 4], [3, 5]], [[2.8, 6.8], [3.2, 6.8]]],
  '\u00b7': [[[2.8, 3.8], [3.2, 3.8]]],
  '\u2022': [[[2, 3], [4, 3], [4, 5], [2, 5], [2, 3]]],
  '$': [[[5, 1], [3.5, 0], [1, 0.5], [0, 2], [1, 3.5], [3, 4], [5, 4.5], [6, 5.5], [4.5, 7], [2, 7], [0.5, 6]], [[3, -0.5], [3, 7.5]]],
  '#': [[[2, 0], [1.5, 7]], [[4.5, 0], [4, 7]], [[0, 2.5], [6, 2.5]], [[0, 4.5], [6, 4.5]]],
  '[': [[[4, 0], [1.5, 0], [1.5, 7], [4, 7]]],
  ']': [[[2, 0], [4.5, 0], [4.5, 7], [2, 7]]],
};
// Uniform tracking: every glyph's advance = its ink width + one fixed bearing
// (BEAR, in size/7 units), with the ink centred in its advance cell. The old
// table gave narrow glyphs (i, l, t, f, j, I) wide advances with right-shifted
// ink, so letter gaps varied ~1.0..4.1 units: words split mid-word ("decis ive",
// "m issile") while other words merged ("tunnelfire"). Ink bounds are computed
// here from the authored outlines above — no external font data.
const BEAR = 2.0;
const INK_B = {};
for (const ch in G) {
  let mn = 1e9, mx = -1e9;
  for (const st of G[ch]) for (const p of st) { mn = Math.min(mn, p[0]); mx = Math.max(mx, p[0]); }
  INK_B[ch] = [mn, mx];
}
function charW(ch) {
  if (ch === ' ') return 3.53; // word gap = BEAR + space advance, ~2.2x a letter gap
  const b = INK_B[ch];
  if (!b) return 6.2;
  return ((b[1] - b[0]) * 0.58 + BEAR) / 0.85;
}

// ---------- text engine ----------
function drawGlyph(ch, x, yTop, size, c, italic) {
  const g = G[ch]; if (!g) return;
  const s = size / 7; // cap height = size; grid y 0..7 = cap (layout space; primitives scale)
  const hs = 0.58; // horizontal scale: condensed serif with side bearings
  const sw = Math.max(0.9, size * 0.11);
  const shear = italic ? 0.16 : 0;
  // centre the ink in its advance cell: ink starts exactly BEAR/2 past the origin,
  // so every letter gap is the same BEAR and words never split or merge.
  const b = INK_B[ch] || [0, 6];
  x = x + (BEAR / 2 - b[0] * hs) * s;
  for (const stroke of g) {
    for (let i = 0; i + 1 < stroke.length; i++) {
      const a = stroke[i], b = stroke[i + 1];
      // compress descenders (grid y>7) to half depth so lines can sit tighter
      const ay1 = a[1] <= 7 ? a[1] : 7 + (a[1] - 7) * 0.5;
      const by1 = b[1] <= 7 ? b[1] : 7 + (b[1] - 7) * 0.5;
      const ax = x + (a[0] + shear * (7 - a[1]) * 0.35) * s * hs;
      const ay = yTop + ay1 * s;
      const bx = x + (b[0] + shear * (7 - b[1]) * 0.35) * s * hs;
      const by = yTop + by1 * s;
      thickLine(ax, ay, bx, by, sw, c);
      // serif feet on vertical strokes
      if (Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) > 3) {
        const foot = 0.5 * s * hs;
        thickLine(ax - foot, ay, ax + foot, ay, sw * 0.9, c);
        thickLine(bx - foot, by, bx + foot, by, sw * 0.9, c);
      }
    }
  }
}
function textW(str, size) {
  let w = 0;
  for (const ch of str) w += charW(ch) * size / 7 * 0.85;
  return w;
}
function drawText(x, yTop, str, size, c, opts = {}) {
  const s = size / 7;
  let cx = x;
  const bold = !!opts.bold, italic = !!opts.italic;
  for (const ch of str) {
    if (ch === ' ') { cx += charW(ch) * s * 0.85; continue; }
    drawGlyph(ch, cx, yTop, size, c, italic);
    if (bold) drawGlyph(ch, cx + 0.55, yTop, size, c, italic);
    cx += charW(ch) * s * 0.85;
  }
  return cx;
}
function wrapText(str, size, maxW) {
  const words = str.split(' ');
  const lines = []; let cur = '';
  for (const wd of words) {
    const t = cur ? cur + ' ' + wd : wd;
    if (textW(t, size) <= maxW || !cur) cur = t;
    else { lines.push(cur); cur = wd; }
  }
  if (cur) lines.push(cur);
  return lines;
}
function drawPara(x, yTop, str, size, maxW, c, lh, opts = {}) {
  const lines = wrapText(str, size, maxW);
  lines.forEach((ln, i) => drawText(x, yTop + i * lh, ln, size, c, opts));
  return lines.length;
}
// small helpers
function rule(x, y, w, h, c) { fillRect(x, y, w, h, c || INK); }
function tagPill(x, y, tag, c) {
  const w = textW(tag, 8) + 10;
  fillRect(x, y, w, 12, c || RED);
  drawText(x + 5, y + 2, tag, 8, PAPER, { bold: true });
  return w;
}
function numBadge(x, y, n, size) {
  const s = String(n);
  const w = textW(s, size) + 8;
  fillCircle(x + w / 2, y + size / 2 + 1, size / 2 + 2, INK);
  drawText(x + 4, y + 1, s, size, PAPER, { bold: true });
  return w;
}
function person(x, y, h, cShirt, cSkin) {
  // tiny standing figure, h = total height px
  const s = h / 14;
  fillCircle(x, y + 1.5 * s, 1.6 * s, cSkin || C('#c89b7a'));
  thickLine(x, y + 3 * s, x, y + 8.5 * s, 2.6 * s, cShirt);
  thickLine(x, y + 4 * s, x - 2.4 * s, y + 7 * s, 1.6 * s, cShirt);
  thickLine(x, y + 4 * s, x + 2.4 * s, y + 7 * s, 1.6 * s, cShirt);
  thickLine(x, y + 8.5 * s, x - 2 * s, y + 13.5 * s, 1.8 * s, INK);
  thickLine(x, y + 8.5 * s, x + 2 * s, y + 13.5 * s, 1.8 * s, INK);
}
function winGrid(x, y, w, h, cols, rows, c) {
  for (let r = 0; r < rows; r++) for (let cc = 0; cc < cols; cc++) {
    if (((r * 7 + cc * 3 + Math.floor(x)) % 4) !== 0)
      fillRect(x + 2 + cc * (w - 4) / cols, y + 3 + r * (h - 6) / rows, 3, 4, c || C('#ffd97a'));
  }
}
function building(x, y, w, h, c, winC) {
  fillRect(x, y, w, h, c);
  // brickwork: horizontal mortar lines
  const dc = [Math.max(0, c[0] - 28), Math.max(0, c[1] - 28), Math.max(0, c[2] - 28)];
  for (let yy = y + 6; yy < y + h - 2; yy += 6) hline(x, x + w, yy, dc);
  const cols = Math.max(1, Math.floor(w / 9)), rows = Math.max(1, Math.floor(h / 11));
  for (let r = 0; r < rows; r++) for (let cc = 0; cc < cols; cc++) {
    if (((r * 7 + cc * 3 + Math.floor(x)) % 5) !== 0)
      fillRect(x + 3 + cc * 9, y + 4 + r * 11, 4, 6, winC || C('#ffd97a'));
  }
}
function flame(x, y, w, h, c1, c2) {
  fillPoly([[x, y + h], [x + w * 0.25, y + h * 0.4], [x + w * 0.5, y], [x + w * 0.75, y + h * 0.45], [x + w, y + h]], c1);
  fillPoly([[x + w * 0.2, y + h], [x + w * 0.4, y + h * 0.55], [x + w * 0.55, y + h * 0.25], [x + w * 0.7, y + h * 0.6], [x + w * 0.8, y + h]], c2);
}
function smoke(x, y, r, c) {
  fillCircle(x, y, r, c); fillCircle(x + r * 0.8, y - r * 0.4, r * 0.8, c); fillCircle(x - r * 0.8, y - r * 0.3, r * 0.75, c);
}
function tree(x, y, h, c) {
  thickLine(x, y, x, y - h * 0.35, 2, C('#5a3a22'));
  fillCircle(x, y - h * 0.55, h * 0.32, c || C('#2e6b34'));
  fillCircle(x - h * 0.18, y - h * 0.4, h * 0.22, c || C('#2e6b34'));
  fillCircle(x + h * 0.18, y - h * 0.4, h * 0.22, c || C('#2e6b34'));
}

// ---------- literal scenes (one per pictured story) ----------
function sceneRiyadh(x, y, w, h) {
  fillRect(x, y, w, h, C('#0d1b33'));
  for (let i = 0; i < 100; i++) fillRect(x + rr(0, w), y + rr(0, h * 0.4), 1.4, 1.4, PAPER);
  fillRect(x, y + h * 0.72, w, h * 0.28, C('#12233d'));
  const base = y + h * 0.72;
  building(x + w * 0.02, base - h * 0.34, w * 0.13, h * 0.34, C('#1c3357'));
  building(x + w * 0.18, base - h * 0.5, w * 0.11, h * 0.5, C('#24406b'));
  // Al Faisaliah Tower: tall shaft + globe
  fillRect(x + w * 0.36, base - h * 0.62, w * 0.05, h * 0.62, C('#2c4d80'));
  winGrid(x + w * 0.36, base - h * 0.62, w * 0.05, h * 0.62, 1, 8, C('#9fc0e8'));
  fillCircle(x + w * 0.385, base - h * 0.6, w * 0.05, C('#7fb2e5'));
  building(x + w * 0.46, base - h * 0.42, w * 0.12, h * 0.42, C('#1c3357'));
  building(x + w * 0.61, base - h * 0.55, w * 0.13, h * 0.55, C('#24406b'));
  building(x + w * 0.78, base - h * 0.3, w * 0.14, h * 0.3, C('#1c3357'));
  building(x + w * 0.9, base - h * 0.44, w * 0.08, h * 0.44, C('#2c4d80'));
  // interceptor streak up, rising missile with flame
  thickLine(x + w * 0.62, y + h * 0.52, x + w * 0.74, y + h * 0.08, 2.5, C('#ffe9a8'));
  thickLine(x + w * 0.66, y + h * 0.55, x + w * 0.76, y + h * 0.14, 1.2, PAPER);
  thickLine(x + w * 0.52, y + h * 0.6, x + w * 0.6, y + h * 0.3, 1.6, C('#ffe9a8'));
  thickLine(x + w * 0.2, y + h * 0.6, x + w * 0.3, y + h * 0.18, 2, C('#ff8c42'));
  fillCircle(x + w * 0.3, y + h * 0.16, 2.5, C('#ffd23f'));
  flame(x + w * 0.26, y + h * 0.18, w * 0.08, h * 0.16, C('#ff7a1a'), C('#ffd23f'));
  // Red Sea port pier below
  fillRect(x, y + h * 0.86, w, h * 0.14, C('#0a2e4a'));
  fillRect(x + w * 0.1, y + h * 0.82, w * 0.5, 3, C('#8a6a3a'));
  fillRect(x + w * 0.62, y + h * 0.84, w * 0.06, h * 0.1, C('#5a5a5a'));
  fillRect(x + w * 0.72, y + h * 0.8, w * 0.05, h * 0.14, C('#3a6b8a'));
  fillCircle(x + w * 0.86, y + h * 0.9, 2, C('#ffd23f'));
  // street crowd watching the sky
  const crowdCols = [C('#e8e8e8'), C('#d8a83a'), C('#2e6b34'), C('#7a1a1a'), C('#1d3f6e')];
  crowdCols.forEach((cc, i) => person(x + w * (0.12 + i * 0.16), y + h * 0.86, 11, cc, C('#c89b7a')));
}
function sceneTunnel(x, y, w, h) {
  fillRect(x, y, w, h, C('#14100c'));
  fillRect(x, y + h * 0.6, w, h * 0.4, C('#2a2118'));
  // tunnel mouth arch
  fillPoly([[x + w * 0.05, y + h], [x + w * 0.05, y + h * 0.45], [x + w * 0.25, y + h * 0.08], [x + w * 0.55, y + h * 0.08], [x + w * 0.75, y + h * 0.45], [x + w * 0.75, y + h]], C('#0a0a0a'));
  thickLine(x + w * 0.05, y + h * 0.45, x + w * 0.25, y + h * 0.08, 2, C('#5a4a34'));
  thickLine(x + w * 0.75, y + h * 0.45, x + w * 0.55, y + h * 0.08, 2, C('#5a4a34'));
  // rock-face hatch around the arch
  for (let i = 0; i < 7; i++) {
    thickLine(x + w * 0.02, y + h * (0.1 + i * 0.06), x + w * 0.2, y + h * (0.16 + i * 0.06), 1, C('#3a2c1c'));
    thickLine(x + w * 0.6, y + h * (0.1 + i * 0.06), x + w * 0.78, y + h * (0.16 + i * 0.06), 1, C('#3a2c1c'));
  }
  // burning semi-trailer
  fillRect(x + w * 0.2, y + h * 0.62, w * 0.34, h * 0.2, C('#7a2a12'));
  fillRect(x + w * 0.54, y + h * 0.68, w * 0.09, h * 0.14, C('#3a3a3a'));
  flame(x + w * 0.22, y + h * 0.34, w * 0.3, h * 0.3, C('#ff5a00'), C('#ffd23f'));
  fillCircle(x + w * 0.26, y + h * 0.86, 4, INK); fillCircle(x + w * 0.46, y + h * 0.86, 4, INK);
  // tunnel ceiling lights and road dashes
  for (let i = 0; i < 6; i++) fillCircle(x + w * (0.12 + i * 0.11), y + h * 0.16, 1.6, C('#ffd97a'));
  for (let i = 0; i < 5; i++) fillRect(x + w * (0.08 + i * 0.18), y + h * 0.93, w * 0.07, 2, C('#e8e8e8'));
  drawText(x + w * 0.78, y + h * 0.14, '600 m', 7, PAPER, { bold: true });
  // bus behind the truck
  fillRect(x + w * 0.66, y + h * 0.6, w * 0.26, h * 0.2, C('#c8a83a'));
  for (let i = 0; i < 4; i++) fillRect(x + w * (0.68 + i * 0.06), y + h * 0.63, w * 0.04, h * 0.08, C('#9fd8e8'));
  // queue of cars held up outside the tunnel
  const carCols = [C('#7a1a1a'), C('#1d3f6e'), C('#5a5a5a'), C('#2e6b34')];
  carCols.forEach((cc, i) => {
    const cx = x + w * (0.08 + i * 0.2);
    fillRect(cx, y + h * 0.9, w * 0.14, h * 0.07, cc);
    fillCircle(cx + 2, y + h * 0.93, 1.8, C('#ffd97a'));
    fillCircle(cx + w * 0.14 - 2, y + h * 0.93, 1.8, C('#ffd97a'));
  });
  // smoke
  smoke(x + w * 0.36, y + h * 0.22, 9, C('#6a6a6a')); smoke(x + w * 0.48, y + h * 0.14, 7, C('#8a8a8a'));
  // fire crews with hoses
  person(x + w * 0.08, y + h * 0.78, 16, C('#e8641a'), C('#c89b7a'));
  person(x + w * 0.14, y + h * 0.8, 15, C('#e8641a'), C('#c89b7a'));
  thickLine(x + w * 0.1, y + h * 0.86, x + w * 0.3, y + h * 0.9, 1.6, C('#e8e8e8'));
  drawText(x + 22, y + 8, 'Jikeng Tunnel · 2.4 km', 7, PAPER);
}
function sceneMarket(x, y, w, h) {
  fillRect(x, y, w, h, C('#f0e9d8'));
  fillRect(x, y + h * 0.62, w, h * 0.38, C('#3a2c1c'));
  // floor tile grid
  for (let i = 1; i < 8; i++) vline(x + w * i / 8, y + h * 0.64, y + h * 0.98, C('#5a4a34'));
  for (let i = 1; i < 3; i++) hline(x, x + w, y + h * (0.64 + i * 0.11), C('#5a4a34'));
  // big falling index board
  fillRect(x + w * 0.06, y + h * 0.06, w * 0.56, h * 0.5, C('#101418'));
  drawText(x + w * 0.1, y + h * 0.1, 'NASDAQ', 9, C('#9fd8e8'), { bold: true });
  drawText(x + w * 0.1, y + h * 0.24, '24,186.78', 11, PAPER, { bold: true });
  drawText(x + w * 0.1, y + h * 0.4, '-2.37%', 11, C('#ff5a4a'), { bold: true });
  fillPoly([[x + w * 0.44, y + h * 0.12], [x + w * 0.52, y + h * 0.3], [x + w * 0.58, y + h * 0.2], [x + w * 0.6, y + h * 0.48]], C('#ff5a4a'));
  // red ticker strip
  fillRect(x + w * 0.66, y + h * 0.06, w * 0.28, h * 0.5, C('#7a1010'));
  drawText(x + w * 0.68, y + h * 0.1, 'NVDA -7.8%', 8, PAPER, { bold: true });
  drawText(x + w * 0.68, y + h * 0.24, 'S&P -1.47%', 8, PAPER, { bold: true });
  drawText(x + w * 0.68, y + h * 0.38, 'VIX 21.67', 8, PAPER, { bold: true });
  // traders
  person(x + w * 0.2, y + h * 0.7, 18, C('#1d3f6e'), C('#c89b7a'));
  person(x + w * 0.42, y + h * 0.72, 17, C('#5a5a5a'), C('#8a6a4a'));
  person(x + w * 0.66, y + h * 0.7, 18, C('#7a1a1a'), C('#c89b7a'));
  fillRect(x + w * 0.82, y + h * 0.66, w * 0.12, h * 0.1, C('#e8e8e8'));
  drawText(x + w * 0.84, y + h * 0.68, 'SELL', 7, RED, { bold: true });
  // ticker tape of falling stocks
  fillRect(x, y + h * 0.9, w, h * 0.1, C('#101418'));
  const tape = ['AAPL -1.2', 'MSFT -2.1', 'NVDA -7.8', 'AMD -5.4', 'TSLA -3.3', 'META -2.0', 'GOOG -1.8', 'AVGO -6.1'];
  tape.forEach((t, i) => drawText(x + w * (0.02 + i * 0.12), y + h * 0.92, t, 6, C('#ff8a7a')));
}
function sceneReko(x, y, w, h) {
  fillRect(x, y, w, h, C('#e8d9b0'));
  fillRect(x, y + h * 0.62, w, h * 0.38, C('#c8a86a'));
  // desert hills and dune contour lines
  fillPoly([[x, y + h * 0.62], [x + w * 0.3, y + h * 0.4], [x + w * 0.6, y + h * 0.62]], C('#d8b878'));
  for (let i = 0; i < 4; i++) thickLine(x + w * (0.05 + i * 0.02), y + h * (0.5 + i * 0.03), x + w * (0.55 - i * 0.02), y + h * (0.5 + i * 0.03), 1, C('#b89a5a'));
  // mine camp: fence, gate, buildings
  fillRect(x + w * 0.06, y + h * 0.5, w * 0.6, h * 0.14, C('#8a7a5a'));
  for (let i = 0; i < 8; i++) vline(x + w * (0.08 + i * 0.07), y + h * 0.42, y + h * 0.5, C('#5a4a34'));
  fillRect(x + w * 0.68, y + h * 0.46, w * 0.26, h * 0.18, C('#6b5a3a'));
  fillRect(x + w * 0.7, y + h * 0.5, w * 0.05, h * 0.06, C('#ffd97a'));
  fillRect(x + w * 0.78, y + h * 0.5, w * 0.05, h * 0.06, C('#ffd97a'));
  // rescue helicopter
  fillCircle(x + w * 0.8, y + h * 0.16, 7, C('#b02020'));
  thickLine(x + w * 0.72, y + h * 0.13, x + w * 0.88, y + h * 0.13, 1.6, INK);
  thickLine(x + w * 0.8, y + h * 0.14, x + w * 0.86, y + h * 0.3, 1.4, INK);
  fillRect(x + w * 0.72, y + h * 0.14, w * 0.16, h * 0.08, C('#b02020'));
  // soldiers and rescued people
  person(x + w * 0.16, y + h * 0.72, 15, C('#3a5a2a'), C('#8a6a4a'));
  person(x + w * 0.24, y + h * 0.74, 14, C('#3a5a2a'), C('#8a6a4a'));
  person(x + w * 0.4, y + h * 0.72, 15, C('#e8e8e8'), C('#c89b7a'));
  person(x + w * 0.48, y + h * 0.74, 14, C('#1d3f6e'), C('#c89b7a'));
  // tents and a supply truck
  fillPoly([[x + w * 0.72, y + h * 0.62], [x + w * 0.8, y + h * 0.48], [x + w * 0.88, y + h * 0.62]], C('#7a6a3a'));
  fillRect(x + w * 0.06, y + h * 0.68, w * 0.12, h * 0.1, C('#5a5a5a'));
  fillRect(x + w * 0.06, y + h * 0.6, w * 0.08, h * 0.08, C('#7a7a7a'));
  fillCircle(x + w * 0.09, y + h * 0.8, 2.5, INK); fillCircle(x + w * 0.15, y + h * 0.8, 2.5, INK);
  drawText(x + 22, y + 6, 'Reko Diq mine camp', 7, INK, { bold: true });
}
function sceneKyiv(x, y, w, h) {
  fillRect(x, y, w, h, C('#1a2438'));
  for (let i = 0; i < 80; i++) fillRect(x + rr(0, w), y + rr(0, h * 0.35), 1.3, 1.3, PAPER);
  const base = y + h * 0.78;
  building(x + w * 0.02, base - h * 0.4, w * 0.16, h * 0.4, C('#2a3a55'));
  building(x + w * 0.22, base - h * 0.55, w * 0.14, h * 0.55, C('#33465f'));
  // damaged building, tilted
  fillPoly([[x + w * 0.42, base], [x + w * 0.44, base - h * 0.42], [x + w * 0.58, base - h * 0.38], [x + w * 0.56, base]], C('#4a3a2a'));
  winGrid(x + w * 0.44, base - h * 0.4, w * 0.12, h * 0.38, 2, 4, C('#ffd97a'));
  smoke(x + w * 0.5, base - h * 0.5, 8, C('#7a7a7a'));
  // rubble at the foot of the damaged building
  for (let i = 0; i < 12; i++) fillRect(x + w * (0.4 + rr(0, 0.2)), base - rr(0, 6), 3, 2, C('#5a4a34'));
  building(x + w * 0.62, base - h * 0.48, w * 0.13, h * 0.48, C('#2a3a55'));
  building(x + w * 0.78, base - h * 0.36, w * 0.18, h * 0.36, C('#33465f'));
  // missile trails and air-defence fire
  thickLine(x + w * 0.15, y + h * 0.5, x + w * 0.3, y + h * 0.08, 2, C('#ff8c42'));
  thickLine(x + w * 0.7, y + h * 0.55, x + w * 0.82, y + h * 0.1, 2, C('#ff8c42'));
  thickLine(x + w * 0.4, base, x + w * 0.5, y + h * 0.3, 1.4, C('#ffe9a8'));
  fillCircle(x + w * 0.5, y + h * 0.28, 2.5, C('#ffd23f'));
  drawText(x + 4, y + h - 11, 'Kyiv under fire', 7, PAPER);
}
function sceneGambia(x, y, w, h) {
  fillRect(x, y, w, h, C('#f2e8cf'));
  fillRect(x, y + h * 0.6, w, h * 0.4, C('#c8b088'));
  // polling station
  fillRect(x + w * 0.06, y + h * 0.3, w * 0.4, h * 0.32, C('#e8e0cc'));
  fillPoly([[x + w * 0.04, y + h * 0.32], [x + w * 0.26, y + h * 0.12], [x + w * 0.48, y + h * 0.32]], C('#b02020'));
  fillRect(x + w * 0.2, y + h * 0.44, w * 0.12, h * 0.18, C('#5a3a22'));
  drawText(x + w * 0.08, y + h * 0.34, 'VOTE', 8, INK, { bold: true });
  // queue of voters
  person(x + w * 0.55, y + h * 0.66, 16, C('#2e6b34'), C('#6a4a2a'));
  person(x + w * 0.64, y + h * 0.68, 15, C('#d8a83a'), C('#6a4a2a'));
  person(x + w * 0.73, y + h * 0.66, 16, C('#1d3f6e'), C('#6a4a2a'));
  person(x + w * 0.82, y + h * 0.68, 15, C('#b02020'), C('#6a4a2a'));
  // sealed drums with candidate photos + marbles
  for (let i = 0; i < 3; i++) {
    const dx = x + w * (0.55 + i * 0.13);
    fillRect(dx, y + h * 0.86, w * 0.09, h * 0.12, C('#3a6b8a'));
    fillRect(dx + 2, y + h * 0.84, w * 0.09 - 4, 3, C('#e8e8e8'));
    fillCircle(dx + w * 0.045, y + h * 0.9, 2, C('#ffd23f'));
  }
  fillCircle(x + w * 0.9, y + h * 0.9, 2.5, C('#2e6b34'));
  fillCircle(x + w * 0.94, y + h * 0.88, 2.5, C('#b02020'));
  // Gambian flag on the station and a ballot box
  thickLine(x + w * 0.5, y + h * 0.3, x + w * 0.5, y + h * 0.1, 1.6, INK);
  fillRect(x + w * 0.5, y + h * 0.1, w * 0.12, h * 0.03, C('#b02020'));
  fillRect(x + w * 0.5, y + h * 0.13, w * 0.12, h * 0.03, C('#e8e8e8'));
  fillRect(x + w * 0.5, y + h * 0.16, w * 0.12, h * 0.03, C('#2e6b34'));
  fillRect(x + w * 0.86, y + h * 0.62, w * 0.1, h * 0.1, C('#8a6a3a'));
}
function sceneFoxconn(x, y, w, h) {
  fillRect(x, y, w, h, C('#e8ecf2'));
  fillRect(x, y + h * 0.66, w, h * 0.34, C('#c8ccd4'));
  // wall screen with rising bars
  fillRect(x + w * 0.05, y + h * 0.06, w * 0.9, h * 0.42, C('#101418'));
  for (let g = 1; g < 4; g++) hline(x + w * 0.07, x + w * 0.93, y + h * (0.14 + g * 0.08), C('#2a2e36'));
  const bars = [0.12, 0.2, 0.16, 0.28, 0.24, 0.36];
  bars.forEach((b, i) => fillRect(x + w * (0.09 + i * 0.14), y + h * 0.44 - h * b, w * 0.09, h * b, C('#2e9e5a')));
  drawText(x + w * 0.08, y + h * 0.09, 'NT$1.2 trillion · +49.3%', 8, C('#7be8a8'), { bold: true });
  // server racks
  for (let i = 0; i < 4; i++) {
    const rx = x + w * (0.08 + i * 0.22);
    fillRect(rx, y + h * 0.54, w * 0.17, h * 0.4, C('#2a2e36'));
    for (let r = 0; r < 4; r++) {
      fillRect(rx + 3, y + h * (0.56 + r * 0.09), w * 0.1, 3, C('#3a5a2a'));
      fillCircle(rx + w * 0.13, y + h * (0.58 + r * 0.09), 1.5, C('#7be8a8'));
    }
  }
  person(x + w * 0.92, y + h * 0.7, 15, C('#e8e8e8'), C('#c89b7a'));
}
function sceneNvidia(x, y, w, h) {
  fillRect(x, y, w, h, C('#e8e0d0'));
  fillRect(x, y + h * 0.6, w, h * 0.4, C('#8a7a5a'));
  // Capitol dome behind
  fillRect(x + w * 0.06, y + h * 0.3, w * 0.3, h * 0.32, C('#d8d0c0'));
  fillCircle(x + w * 0.21, y + h * 0.28, w * 0.09, C('#c8c0b0'));
  fillRect(x + w * 0.2, y + h * 0.16, 2, h * 0.12, C('#8a7a5a'));
  // hearing room: witness table + transcript pages + chip
  fillRect(x + w * 0.42, y + h * 0.5, w * 0.4, h * 0.14, C('#5a3a22'));
  fillRect(x + w * 0.46, y + h * 0.38, w * 0.1, h * 0.12, PAPER);
  fillRect(x + w * 0.58, y + h * 0.36, w * 0.1, h * 0.14, PAPER);
  for (let i = 0; i < 3; i++) { hline(x + w * 0.47, x + w * 0.55, y + h * (0.41 + i * 0.03), C('#8a8a8a')); hline(x + w * 0.59, x + w * 0.67, y + h * (0.39 + i * 0.03), C('#8a8a8a')); }
  // chip
  fillRect(x + w * 0.84, y + h * 0.34, w * 0.12, h * 0.2, C('#1a5a2a'));
  for (let i = 0; i < 3; i++) { hline(x + w * 0.82, x + w * 0.84, y + h * (0.38 + i * 0.06), C('#c8c8c8')); hline(x + w * 0.96, x + w * 0.98, y + h * (0.38 + i * 0.06), C('#c8c8c8')); }
  drawText(x + w * 0.85, y + h * 0.4, 'GPU', 6, PAPER, { bold: true });
  person(x + w * 0.52, y + h * 0.3, 15, C('#1a1a1a'), C('#c89b7a'));
  // audience heads in rows
  for (let r = 0; r < 2; r++) for (let i = 0; i < 7; i++) {
    fillCircle(x + w * (0.1 + i * 0.12), y + h * (0.82 + r * 0.08), 3, C(['#1d3f6e', '#5a5a5a', '#7a1a1a'][(i + r) % 3]));
  }
}
function sceneTunisia(x, y, w, h) {
  fillRect(x, y, w, h * 0.5, C('#f2c98a'));
  fillRect(x, y + h * 0.5, w, h * 0.5, C('#2a6b8a'));
  fillCircle(x + w * 0.8, y + h * 0.2, 10, C('#ffdf6a'));
  // coast strip
  fillRect(x, y + h * 0.46, w, h * 0.08, C('#d8c090'));
  // rescue boat
  fillPoly([[x + w * 0.1, y + h * 0.62], [x + w * 0.42, y + h * 0.62], [x + w * 0.38, y + h * 0.74], [x + w * 0.14, y + h * 0.74]], C('#e8641a'));
  thickLine(x + w * 0.26, y + h * 0.62, x + w * 0.26, y + h * 0.42, 2, INK);
  person(x + w * 0.26, y + h * 0.5, 14, C('#e8e8e8'), C('#c89b7a'));
  person(x + w * 0.34, y + h * 0.56, 13, C('#e8641a'), C('#c89b7a'));
  // life jackets in the water
  for (let i = 0; i < 5; i++) {
    const lx = x + w * (0.55 + i * 0.08), ly = y + h * (0.8 + (i % 2) * 0.08);
    ellipse(lx, ly, 7, 4, C('#ff7a1a'));
    fillRect(lx - 5, ly - 1, 10, 2, C('#ffd23f'));
  }
  // wave lines across the sea
  for (let i = 0; i < 14; i++) {
    const wx = x + rr(0, w - 12), wy = y + h * rr(0.55, 0.95);
    thickLine(wx, wy, wx + 8, wy, 1, C('#7fb2d8'));
  }
  drawText(x + 22, y + 6, 'Off the Tunisian coast', 7, INK, { bold: true });
}
function sceneNZ(x, y, w, h) {
  fillRect(x, y, w, h, C('#eef0e8'));
  fillRect(x, y + h * 0.62, w, h * 0.38, C('#c8c4b0'));
  // recount table with ballot papers
  fillRect(x + w * 0.08, y + h * 0.5, w * 0.84, h * 0.16, C('#8a6a3a'));
  for (let i = 0; i < 5; i++) hline(x + w * 0.1, x + w * 0.9, y + h * (0.53 + i * 0.025), C('#6b5230'));
  for (let i = 0; i < 5; i++) {
    const bx = x + w * (0.12 + i * 0.15);
    fillRect(bx, y + h * (0.4 + (i % 2) * 0.03), w * 0.11, h * 0.12, PAPER);
    hline(bx + 2, bx + w * 0.1, y + h * (0.45 + (i % 2) * 0.03), C('#5a5a5a'));
    hline(bx + 2, bx + w * 0.08, y + h * (0.49 + (i % 2) * 0.03), C('#5a5a5a'));
    fillRect(bx + w * 0.03, y + h * (0.42 + (i % 2) * 0.03), 4, 4, C('#b02020'));
  }
  person(x + w * 0.18, y + h * 0.3, 15, C('#1d3f6e'), C('#c89b7a'));
  person(x + w * 0.5, y + h * 0.28, 15, C('#2e6b34'), C('#8a6a4a'));
  person(x + w * 0.8, y + h * 0.3, 15, C('#5a5a5a'), C('#c89b7a'));
  // stacked ballot boxes and a tally sheet
  fillRect(x + w * 0.88, y + h * 0.44, w * 0.09, h * 0.08, C('#8a6a3a'));
  fillRect(x + w * 0.88, y + h * 0.52, w * 0.09, h * 0.08, C('#6b5a3a'));
  drawText(x + 22, y + 6, 'Judicial recount', 7, INK, { bold: true });
}
function sceneBolton(x, y, w, h) {
  fillRect(x, y, w, h, C('#dfe4ea'));
  // courthouse columns and steps
  fillRect(x + w * 0.1, y + h * 0.2, w * 0.8, h * 0.12, C('#b8b0a0'));
  fillPoly([[x + w * 0.08, y + h * 0.22], [x + w * 0.5, y + h * 0.02], [x + w * 0.92, y + h * 0.22]], C('#c8c0b0'));
  for (let i = 0; i < 4; i++) fillRect(x + w * (0.14 + i * 0.2), y + h * 0.32, w * 0.07, h * 0.3, C('#e8e4da'));
  for (let i = 0; i < 4; i++) vline(x + w * (0.17 + i * 0.2), y + h * 0.34, y + h * 0.6, C('#c8c0b0'));
  // crowd heads on the steps
  for (let i = 0; i < 6; i++) fillCircle(x + w * (0.12 + i * 0.15), y + h * 0.88, 3, C('#5a5a5a'));
  fillRect(x, y + h * 0.62, w, h * 0.1, C('#a8a094'));
  fillRect(x, y + h * 0.72, w, h * 0.1, C('#989088'));
  fillRect(x, y + h * 0.82, w, h * 0.18, C('#888078'));
  // documents and security figures
  fillRect(x + w * 0.42, y + h * 0.52, w * 0.14, h * 0.12, PAPER);
  hline(x + w * 0.44, x + w * 0.54, y + h * 0.56, C('#5a5a5a'));
  hline(x + w * 0.44, x + w * 0.52, y + h * 0.59, C('#5a5a5a'));
  person(x + w * 0.3, y + h * 0.5, 16, C('#1a1a1a'), C('#c89b7a'));
  person(x + w * 0.68, y + h * 0.5, 16, C('#1d3f6e'), C('#8a6a4a'));
  drawText(x + 4, y + h - 11, '6 months', 7, INK, { bold: true });
}
function sceneCuba(x, y, w, h) {
  fillRect(x, y, w, h, C('#9fd8e8'));
  fillCircle(x + w * 0.85, y + h * 0.16, 9, C('#ffdf6a'));
  const base = y + h * 0.8;
  building(x + w * 0.02, base - h * 0.3, w * 0.12, h * 0.3, C('#e8a8a0'));
  building(x + w * 0.16, base - h * 0.44, w * 0.12, h * 0.44, C('#d8c090'));
  building(x + w * 0.3, base - h * 0.24, w * 0.14, h * 0.24, C('#a8c8d8'));
  building(x + w * 0.48, base - h * 0.36, w * 0.12, h * 0.36, C('#e8a8a0'));
  building(x + w * 0.62, base - h * 0.28, w * 0.14, h * 0.28, C('#d8c090'));
  building(x + w * 0.78, base - h * 0.4, w * 0.16, h * 0.4, C('#a8c8d8'));
  // small plane
  fillPoly([[x + w * 0.35, y + h * 0.2], [x + w * 0.62, y + h * 0.2], [x + w * 0.58, y + h * 0.26], [x + w * 0.38, y + h * 0.26]], C('#e8e8e8'));
  fillPoly([[x + w * 0.44, y + h * 0.14], [x + w * 0.52, y + h * 0.14], [x + w * 0.5, y + h * 0.22], [x + w * 0.46, y + h * 0.22]], C('#c8c8c8'));
  // leaflets falling
  for (let i = 0; i < 8; i++) {
    const lx = x + w * (0.4 + i * 0.05), ly = y + h * (0.3 + (i % 3) * 0.14);
    fillRect(lx, ly, 5, 7, PAPER);
    hline(lx + 1, lx + 4, ly + 2, C('#5a5a5a'));
  }
  drawText(x + 22, y + 6, 'Havana', 7, INK, { bold: true });
}
function sceneBelgium(x, y, w, h) {
  fillRect(x, y, w, h, C('#e8e4da'));
  // Brussels government building
  fillRect(x + w * 0.08, y + h * 0.28, w * 0.84, h * 0.34, C('#c8bfa8'));
  winGrid(x + w * 0.08, y + h * 0.28, w * 0.84, h * 0.34, 8, 2, C('#5a4a34'));
  fillPoly([[x + w * 0.06, y + h * 0.3], [x + w * 0.5, y + h * 0.1], [x + w * 0.94, y + h * 0.3]], C('#8a7a5a'));
  for (let i = 0; i < 5; i++) fillRect(x + w * (0.13 + i * 0.15), y + h * 0.38, w * 0.07, h * 0.16, C('#5a4a34'));
  // flags
  thickLine(x + w * 0.2, y + h * 0.28, x + w * 0.2, y + h * 0.1, 1.6, INK);
  fillRect(x + w * 0.2, y + h * 0.1, w * 0.1, h * 0.07, C('#1d3f6e'));
  thickLine(x + w * 0.78, y + h * 0.28, x + w * 0.78, y + h * 0.1, 1.6, INK);
  fillRect(x + w * 0.78, y + h * 0.1, w * 0.1, h * 0.07, C('#ffd23f'));
  // negotiators at a table
  fillRect(x + w * 0.2, y + h * 0.72, w * 0.6, h * 0.08, C('#5a3a22'));
  person(x + w * 0.3, y + h * 0.56, 14, C('#1a1a1a'), C('#c89b7a'));
  person(x + w * 0.5, y + h * 0.56, 14, C('#5a5a5a'), C('#8a6a4a'));
  person(x + w * 0.7, y + h * 0.56, 14, C('#1d3f6e'), C('#c89b7a'));
  drawText(x + 4, y + h - 11, 'Talks resume Monday', 7, INK, { bold: true });
}
function sceneArgentina(x, y, w, h) {
  fillRect(x, y, w, h, C('#f2e8d8'));
  fillRect(x, y + h * 0.66, w, h * 0.34, C('#b8a888'));
  // street buildings
  building(x + w * 0.02, y + h * 0.3, w * 0.16, h * 0.36, C('#d8a8a0'));
  building(x + w * 0.2, y + h * 0.22, w * 0.14, h * 0.44, C('#a8c8a0'));
  building(x + w * 0.66, y + h * 0.26, w * 0.14, h * 0.4, C('#d8c090'));
  building(x + w * 0.82, y + h * 0.34, w * 0.16, h * 0.32, C('#a8b8d8'));
  // market board with forecast
  fillRect(x + w * 0.38, y + h * 0.3, w * 0.26, h * 0.3, C('#1a1a1a'));
  drawText(x + w * 0.4, y + h * 0.33, 'OECD 2026', 8, C('#ffd23f'), { bold: true });
  drawText(x + w * 0.4, y + h * 0.44, '0.8%', 12, PAPER, { bold: true });
  drawText(x + w * 0.4, y + h * 0.52, 'growth cut', 7, C('#c8c8c8'));
  // shoppers
  person(x + w * 0.44, y + h * 0.68, 15, C('#b02020'), C('#c89b7a'));
  person(x + w * 0.56, y + h * 0.7, 14, C('#2e6b34'), C('#8a6a4a'));
  tree(x + w * 0.08, y + h * 0.66, 16, C('#2e6b34'));
  // market stalls with awnings
  fillRect(x + w * 0.62, y + h * 0.6, w * 0.14, h * 0.08, C('#8a6a3a'));
  fillPoly([[x + w * 0.6, y + h * 0.6], [x + w * 0.69, y + h * 0.52], [x + w * 0.78, y + h * 0.6]], C('#b02020'));
  for (let i = 0; i < 4; i++) fillCircle(x + w * (0.64 + i * 0.03), y + h * 0.62, 1.6, C('#e8a83a'));
  drawText(x + 22, y + 6, 'Buenos Aires', 7, INK, { bold: true });
}
const SCENES = { 1: sceneRiyadh, 2: sceneTunnel, 3: sceneMarket, 4: sceneReko, 5: sceneKyiv, 6: sceneGambia, 7: sceneFoxconn, 8: sceneNvidia, 9: sceneTunisia, 10: sceneNZ, 11: sceneBolton, 12: sceneCuba, 13: sceneBelgium, 14: sceneArgentina };

// ---------- world map (schematic coastlines, equirectangular) ----------
const CONTINENTS = [
  [[-168, 66], [-140, 70], [-120, 72], [-95, 80], [-80, 73], [-65, 62], [-55, 52], [-60, 45], [-75, 35], [-80, 25], [-85, 20], [-95, 18], [-105, 20], [-115, 28], [-125, 40], [-125, 48], [-150, 60], [-168, 66]],
  [[-55, 60], [-40, 65], [-25, 70], [-20, 76], [-45, 80], [-60, 76], [-58, 68], [-55, 60]],
  [[-80, 10], [-60, 8], [-50, 0], [-35, -8], [-40, -20], [-48, -28], [-58, -35], [-70, -40], [-73, -50], [-70, -55], [-75, -35], [-80, -20], [-80, -5], [-80, 10]],
  [[-17, 15], [-10, 30], [0, 35], [10, 37], [20, 32], [32, 31], [35, 28], [40, 15], [43, 11], [51, 10], [40, 0], [40, -15], [35, -25], [25, -35], [18, -32], [12, -18], [9, 4], [-8, 4], [-17, 15]],
  [[-10, 36], [-9, 43], [-2, 48], [-5, 50], [0, 51], [5, 53], [8, 57], [10, 59], [18, 56], [21, 55], [24, 59], [28, 60], [30, 62], [25, 65], [20, 70], [18, 69], [12, 58], [8, 55], [5, 58], [0, 53], [-5, 48], [-10, 44], [-10, 36]],
  [[30, 62], [40, 68], [60, 70], [80, 73], [100, 77], [120, 73], [140, 72], [160, 70], [178, 66], [170, 60], [160, 55], [140, 45], [135, 40], [127, 38], [122, 32], [120, 25], [108, 18], [105, 10], [100, 8], [95, 15], [90, 22], [85, 20], [80, 15], [75, 10], [72, 20], [66, 25], [58, 26], [52, 28], [48, 30], [42, 32], [36, 36], [30, 36], [30, 42], [30, 50], [30, 62]],
  [[113, -22], [114, -30], [115, -35], [125, -32], [130, -32], [135, -35], [140, -38], [145, -38], [150, -37], [153, -32], [150, -25], [146, -19], [142, -15], [142, -11], [136, -12], [132, -11], [126, -14], [122, -17], [118, -20], [113, -22]],
  [[95, 5], [105, -5], [115, -8], [120, -10], [130, -3], [135, -5], [140, -8], [115, 0], [105, 5], [95, 5]],
  [[130, 31], [135, 34], [140, 38], [142, 42], [140, 45], [138, 38], [132, 33], [130, 31]],
  [[-5, 50], [-3, 53], [-5, 56], [-2, 58], [0, 53], [-2, 51], [-5, 50]],
  [[167, -45], [170, -42], [174, -40], [177, -38], [175, -41], [172, -43], [167, -45]],
];
const PINS = [
  [1, 46.7, 24.6], [2, 120.2, 27.3], [3, -74, 40.7], [4, 62.1, 29.1],
  [5, 30.5, 50.4], [6, -16.6, 13.5], [7, 121, 25], [8, -77, 38.9],
  [9, 10, 34], [10, 174.8, -41.3], [11, -73.5, 40.2], [12, -82.4, 23.1],
  [13, 4.35, 50.85], [14, -58.4, -34.6],
];
function drawMap(mx, my, mw, mh) {
  fillRect(mx, my, mw, mh, C('#dcebf5'));
  const X = lon => mx + (lon + 180) / 360 * mw;
  const Y = lat => my + (85 - lat) / 145 * mh;
  // graticule every 15 degrees
  for (let lon = -165; lon <= 165; lon += 15) vline(Math.round(X(lon)), my, my + mh, C('#b8d0e2'));
  for (let lat = -60; lat <= 75; lat += 15) hline(mx, mx + mw, Math.round(Y(lat)), C('#b8d0e2'));
  for (let lon = -150; lon <= 150; lon += 30) drawText(X(lon) - 8, my + 2, (lon < 0 ? -lon + 'W' : lon === 0 ? '0' : lon + 'E'), 6, C('#7a9ab0'));
  for (let lat = -60; lat <= 60; lat += 30) drawText(mx + 2, Y(lat) - 3, (lat > 0 ? lat + 'N' : lat < 0 ? -lat + 'S' : '0'), 6, C('#7a9ab0'));
  for (const poly of CONTINENTS) {
    // subdivide edges with small deterministic jitter for a hand-drawn coastline
    const fine = [];
    for (let i = 0; i + 1 < poly.length; i++) {
      const a = poly[i], b = poly[i + 1];
      for (let k = 0; k < 10; k++) {
        const t = k / 10;
        const jx = (rnd() - 0.5) * 3, jy = (rnd() - 0.5) * 3;
        fine.push([a[0] + (b[0] - a[0]) * t + jx, a[1] + (b[1] - a[1]) * t + jy]);
      }
    }
    const pts = fine.map(p => [X(p[0]), Y(p[1])]);
    fillPoly(pts, C('#e8e0c8'));
    for (let i = 0; i + 1 < pts.length; i++) thickLine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 1, C('#7a6a4a'));
  }
  drawText(X(-100), Y(52), 'N. America', 7, GREY);
  drawText(X(-62), Y(-18), 'S. America', 7, GREY);
  drawText(X(8), Y(6), 'Africa', 7, GREY);
  drawText(X(12), Y(58), 'Europe', 7, GREY);
  drawText(X(95), Y(52), 'Asia', 7, GREY);
  drawText(X(128), Y(-30), 'Australia', 7, GREY);
  drawText(X(-160), Y(10), 'Pacific', 7, GREY);
  drawText(X(-40), Y(-40), 'Atlantic', 7, GREY);
  drawText(X(70), Y(-45), 'Indian Ocean', 7, GREY);
  drawText(X(150), Y(35), 'Japan', 6.5, GREY);
  drawText(X(78), Y(28), 'India', 6.5, GREY);
  drawText(X(103), Y(16), 'China', 6.5, GREY);
  drawText(X(-100), Y(28), 'Mexico', 6.5, GREY);
  drawText(X(-48), Y(-12), 'Brazil', 6.5, GREY);
  drawText(X(20), Y(-25), 'S. Africa', 6.5, GREY);
  drawText(X(160), Y(-44), 'N.Z.', 6.5, GREY);
  drawText(X(42), Y(62), 'Russia', 6.5, GREY);
  drawText(X(-2), Y(40), 'Spain', 6.5, GREY);
  drawText(X(14), Y(47), 'Germany', 6.5, GREY);
  drawText(X(-95), Y(62), 'Canada', 6.5, GREY);
  drawText(X(-88), Y(38), 'U.S.A.', 6.5, GREY);
  drawText(X(135), Y(-22), 'Indonesia', 6.5, GREY);
  // ocean wave ticks
  for (let i = 0; i < 70; i++) {
    const wx = mx + rr(6, mw - 14), wy = my + rr(6, mh - 8);
    thickLine(wx, wy, wx + 5, wy, 1, C('#9fc0d8'));
  }
  // small island dots across the Pacific and Caribbean
  const islands = [[-155, 20], [-140, 10], [-120, -5], [-100, -12], [-80, 8], [-70, 12], [-60, 15], [150, 5], [160, -8], [170, -12], [-170, -14], [175, -20], [-125, 35], [105, -2], [115, -6], [95, 8], [85, -4], [-95, -2], [-85, -8], [145, 12]];
  for (const [lon, lat] of islands) fillCircle(X(lon), Y(lat), 1.6, C('#7a6a4a'));
  // dashed shipping routes with arrowheads
  const routes = [
    [[-70, 30], [-40, 25], [-10, 30], [10, 36], [32, 31], [45, 12], [60, 5]],
    [[-120, 30], [-150, 10], [170, -5], [140, 10], [122, 25]],
    [[-75, 40], [-50, 30], [-20, 10], [0, -10], [20, -30]],
  ];
  for (const rt of routes) {
    for (let i = 0; i + 1 < rt.length; i++) {
      const ax = X(rt[i][0]), ay = Y(rt[i][1]), bx = X(rt[i + 1][0]), by = Y(rt[i + 1][1]);
      const segs = 12;
      for (let s = 0; s < segs; s += 2) {
        const t0 = s / segs, t1 = (s + 1) / segs;
        thickLine(ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1, 1, C('#4a7a9a'));
      }
    }
    const e = rt[rt.length - 1];
    fillPoly([[X(e[0]), Y(e[1]) - 3], [X(e[0]) + 5, Y(e[1])], [X(e[0]), Y(e[1]) + 3]], C('#4a7a9a'));
  }
  // overlapping pairs are nudged apart with a leader tick from the true spot:
  // 3 (Wall Street) vs 11 (Washington) on the US east coast, 2 (Fujian) vs 7 (Taiwan)
  const PIN_OFF = { 2: [-13, -9], 3: [-12, -12], 7: [13, 10], 11: [16, 12] };
  for (const [n, lon, lat] of PINS) {
    const tx = X(lon), ty = Y(lat);
    const off = PIN_OFF[n] || [0, 0];
    const px0 = tx + off[0], py0 = ty + off[1];
    if (off[0] || off[1]) {
      fillCircle(tx, ty, 1.8, RED);
      thickLine(tx, ty, px0, py0, 1, RED);
    }
    fillCircle(px0, py0, 7, RED);
    fillCircle(px0, py0, 5.5, PAPER);
    fillCircle(px0, py0, 4.5, RED);
    drawText(px0 - textW(String(n), 7) / 2, py0 - 3.5, String(n), 7, PAPER, { bold: true });
  }
}

// ---------- story data ----------
const HEROES = [
  { n: 1, head: 'Coalition launches decisive response after Houthi missile at Riyadh',
    teaser: 'One Houthi ballistic missile aimed at Riyadh is intercepted early on Saturday, while a strike on the Farasan port pier causes limited damage and no injuries. The coalition destroys 1 launch platform in Sanaa as the Houthis threaten Al Faisaliah Tower and Aramco HQ.',
    src: 'Reuters · SPA · Al Masirah', tag: 'CONFIRMED', region: 'Middle East' },
  { n: 2, head: 'Fujian tunnel fire kills 26 as truck tyres ignite',
    teaser: 'A semi-trailer\u2019s tyres ignite at 11:50 p.m. on Friday, 600 m from the exit of the 2.4 km Jikeng Tunnel in Fuding, Fujian. 22 people die at the scene and 4 more in hospital; 58 vehicles are trapped and 10 are injured, with 5 detained.',
    src: 'Xinhua · CCTV · Reuters · AFP', tag: 'CONFIRMED', region: 'Asia' },
  { n: 3, head: 'Wall Street sell-off as Nvidia slides 7.8%',
    teaser: 'The Nasdaq falls 2.37% to 24,186.78 and the S&P 500 drops 1.47% to 7,297.07 as Nvidia slides 7.8% and chip stocks plunge 6.4%. November payrolls shed 6,000 jobs against 90,000 expected, and the VIX jumps 17.4% to 21.67.',
    src: 'AP · CNBC · Barron\u2019s', tag: 'CONFIRMED', region: 'North America' },
];
const SECONDARY = [
  { n: 4, head: 'Gunmen raid Reko Diq mine, seize about 30 hostages',
    teaser: 'BLF fighters raid the Reko Diq mine camp; about 30 hostages are held, including 2 Australians. 5 killed, 14 wounded.',
    src: 'AP · AAP · CNN', tag: 'CONFIRMED' },
  { n: 5, head: 'Russian strikes kill 4 as Kyiv urges talks date',
    teaser: 'Russian strikes kill 4, Zelenskyy says, with 2 killed in Kyiv on Friday evening. Zircon missiles hit 36 sites.',
    src: 'Reuters · AP', tag: 'CONFIRMED' },
  { n: 6, head: 'Gambia votes as Barrow seeks third term',
    teaser: '1,146,474 voters are registered at 1,773 stations in 53 constituencies; polls run 08:00–17:00 GMT. 7 candidates stand.',
    src: 'AFP · Reuters', tag: 'CONFIRMED' },
  { n: 7, head: 'Foxconn posts record November sales',
    teaser: 'November revenue hits NT$1.2 trillion ($38.2B), up 49.3%, a record month. Eleven-month sales reach NT$10.24 trillion.',
    src: 'Investing.com · Bloomberg', tag: 'CONFIRMED' },
  { n: 8, head: 'House releases Huang testimony transcript',
    teaser: 'The House releases the transcript of Jensen Huang\u2019s nearly 11-hour testimony. Nvidia\u2019s 10-Q is due 9 December.',
    src: 'TechCrunch · SEC filing · AP', tag: 'CONFIRMED' },
  { n: 9, head: 'At least 23 migrants dead off Tunisia',
    teaser: 'At least 23 migrants are dead, including 4 children, after a boat sinks off the Tunisian coast. The search continues.',
    src: 'Reuters', tag: 'REPORTED' },
  { n: 10, head: 'Recount confirms Labour win in New Zealand',
    teaser: 'A judicial recount confirms Labour\u2019s victory in a closely contested electorate. Coalition formation remains unresolved.',
    src: 'Reuters', tag: 'CONFIRMED' },
  { n: 11, head: 'Bolton jailed for six months',
    teaser: 'Former US national security adviser John Bolton is sentenced to 6 months in prison for retaining classified intelligence.',
    src: 'AP', tag: 'CONFIRMED' },
  { n: 12, head: 'Plane drops leaflets over Havana',
    teaser: 'A plane drops leaflets over Havana calling for elections, the latest pressure move as Cuba\u2019s hardship deepens.',
    src: 'AP', tag: 'REPORTED' },
  { n: 13, head: 'Belgium calls talks to save coalition',
    teaser: 'PM Bart De Wever calls renewed coalition talks for Monday to avoid a government collapse over the budget.',
    src: 'Reuters', tag: 'REPORTED' },
  { n: 14, head: 'OECD cuts Argentina growth to 0.8%',
    teaser: 'The OECD cuts its 2026 growth forecast for Argentina to 0.8%, citing weaker demand and fiscal tightening.',
    src: 'OECD · Reuters', tag: 'OFFICIAL' },
];
const INDEX = [
  [15, 'Hormuz', 'Iran claims a second US F-16 was downed; the US says the first cause is unknown.', 'CLAIM'],
  [16, 'Hormuz', 'the IRGC Navy claims it seized an unmanned US vessel; the claim is not confirmed.', 'CLAIM'],
  [17, 'France', 'Paris and London denounce a fake Kremlin call attributed to their leaders.', 'REPORTED'],
  [18, 'Lithuania', 'Vilnius pauses a troop deployment to the Kaliningrad border pending a review.', 'OFFICIAL'],
  [19, 'Poland', 'ministers want Russian athletes barred from all events, even neutrals.', 'OFFICIAL'],
  [20, 'Indonesia', 'a high-school student\u2019s death in Malang exposes the scale of bullying.', 'REPORTED'],
  [21, 'Technology', 'Google and Mozilla drop the P-256 standard after an NSA advisory.', 'REPORTED'],
  [22, 'Washington', 'Mike Waltz is appointed White House spokesman.', 'OFFICIAL'],
  [23, 'Washington', 'Trump warns of tariffs of up to 300% on firms that do not build US plants.', 'REPORTED'],
  [24, 'Washington', 'Trump renews his call for a $1.5 trillion defence budget.', 'REPORTED'],
  [25, 'Ukraine', 'Europe, NATO and Kyiv urge Russia to set a talks date.', 'CONFIRMED'],
  [26, 'Ukraine', 'a drone hits a flat block in Podilsk; four, including a child, are rescued.', 'REPORTED'],
  [27, 'Ukraine', 'a jet-powered drone kills two in Merefa, Kharkiv region.', 'REPORTED'],
  [28, 'Ukraine', 'a morning missile attack damages infrastructure in Kaniv, Cherkasy region.', 'REPORTED'],
  [29, 'Sanaa', 'Houthi media say raids on al-Buhouth injured 12, damaging homes.', 'CLAIM'],
  [30, 'Sanaa', 'the coalition says it destroyed a missile platform used in an attack on Jazan.', 'OFFICIAL'],
  [31, 'Farasan', 'a Houthi missile hits the Farasan pier; limited damage, no injuries.', 'CONFIRMED'],
  [32, 'Germany', 'the AfD seeks to install its first state premier in Saxony-Anhalt.', 'REPORTED'],
  [33, 'Cuba', 'Reuters says sea turtles face protection strains as hardship bites conservation.', 'REPORTED'],
  [34, 'Markets', 'gold rises 1.22% to $3,817 as WTI crude falls 1.43% to $83.15 a barrel.', 'CONFIRMED'],
  [35, 'Markets', 'the PHLX index drops 6.4% to 9,362.48 as chip stocks plunge.', 'CONFIRMED'],
  [36, 'Yemen', 'the coalition tells civilians to leave the al-Sabaha fuel depot in Sanaa.', 'OFFICIAL'],
  [37, 'Riyadh', 'the Houthis claim they attacked the financial district; Reuters could not confirm it.', 'CLAIM'],
  [38, 'Pakistan', 'PM Shehbaz Sharif says the safe recovery of the hostages is the top priority.', 'OFFICIAL'],
  [39, 'Gambia', 'voting at one Brikama station is delayed 20 minutes after a recount demand.', 'REPORTED'],
  [40, 'Fujian', '74 firefighters and 14 vehicles attend; the fire is out by midday Saturday.', 'CONFIRMED'],
];
const TIMELINE = [
  ['05:07', 'Fujian toll confirmed at 26', 2],
  ['08:00', 'Gambia polls open', 6],
  ['08:23', 'Foxconn November sales reported', 7],
  ['10:21', 'Sky News reports Fujian toll at 26', 2],
  ['16:20', 'Coalition launches decisive response', 1],
  ['17:00', 'Gambia polls close', 6],
  ['21:05', 'Houthis threaten Faisaliah Tower', 1],
];
const LEGEND = [['Middle East', 8], ['Asia', 6], ['North America', 9], ['Europe', 10], ['Africa', 3], ['Latin America', 3], ['Oceania', 1]];
const MARKETS = [
  ['Nasdaq', '-2.37%', '24,186.78'], ['S&P 500', '-1.47%', '7,297.07'], ['VIX', '+17.4%', '21.67'],
  ['Gold', '+1.22%', '$3,817'], ['WTI crude', '-1.43%', '$83.15'], ['PHLX Semis', '-6.4%', '9,362.48'],
];

// ---------- page layout ----------
const MX = 14, CW = 996, RX = MX + CW;
function center(str, size, y, c, opts) {
  drawText((W - textW(str, size)) / 2, y, str, size, c, opts);
}
function drawHero(h, x, w, y0) {
  const y = y0;
  numBadge(x, y, h.n, 11);
  tagPill(x + 34, y + 1, h.tag);
  const rw = textW(h.region, 8);
  drawText(x + w - rw, y + 2, h.region, 8, GREY);
  SCENES[h.n](x, y + 14, w, 76);
  // data chip over the scene corner
  const chip = ['1 intercepted', '26 dead', 'Nasdaq -2.37%'][h.n - 1];
  const cw = textW(chip, 7) + 10;
  fillRect(x + w - cw - 3, y + 17, cw, 12, PAPER);
  drawText(x + w - cw + 2, y + 19, chip, 7, RED, { bold: true });
  drawPara(x, y + 94, h.head, 11.5, w, INK, 14, { bold: true });
  const tl = drawPara(x, y + 124, h.teaser, 9, w, INK, 11);
  drawText(x, y + 124 + tl * 11 + 3, 'Sources: ' + h.src, 8, GREY, { italic: true });
  rule(x, y + 196, w, 1, LGREY);
}
function drawSecondary(s, x, w, y0) {
  SCENES[s.n](x, y0 + 2, w, 60);
  numBadge(x + 3, y0 + 4, s.n, 9);
  const tw = textW(s.tag, 7) + 8;
  fillRect(x + w - tw - 3, y0 + 4, tw, 11, s.tag === 'REPORTED' || s.tag === 'CLAIM' ? C('#5a5a5a') : RED);
  drawText(x + w - tw + 1, y0 + 6, s.tag, 7, PAPER, { bold: true });
  // data chip at the scene's lower-right corner
  const chip = { 4: '30 hostages', 5: '36 sites hit', 6: '1,146,474 voters', 7: 'NT$1.2T', 8: '11 hours', 9: '23 dead', 10: 'recount', 11: '6 months', 12: 'leaflets', 13: 'talks Monday', 14: '0.8%' }[s.n];
  const cw = textW(chip, 6.5) + 8;
  fillRect(x + w - cw - 3, y0 + 48, cw, 11, PAPER);
  drawText(x + w - cw + 1, y0 + 50, chip, 6.5, RED, { bold: true });
  drawPara(x, y0 + 65, s.head, 9.5, w, INK, 11.5, { bold: true });
  drawPara(x, y0 + 89, s.teaser, 8, w, INK, 10);
  drawText(x, y0 + 131, 'Sources: ' + s.src, 7, GREY, { italic: true });
  rule(x, y0 + 139, w, 1, LGREY);
}
function drawIndexItem(it, x, y, w) {
  const [n, place, clause, tag] = it;
  const lead = n + '. ' + place + ': ';
  const full = lead + clause + ' \u00b7 ' + tag;
  const lines = wrapText(full, 7.5, w);
  let cx = x, first = true;
  lines.forEach((ln, li) => {
    if (li === 0) {
      const lw = textW(lead, 7.5);
      drawText(x, y, lead, 7.5, INK, { bold: true });
      drawText(x + lw, y, ln.slice(lead.length), 7.5, INK);
    } else {
      drawText(x, y + li * 11, ln, 7.5, INK);
    }
    first = false;
  });
  return lines.length * 11;
}
function drawPage() {
  // masthead
  rule(MX, 8, CW, 2, INK);
  center('The world in one page \u2014 verified, sourced, dated', 8.5, 13, GREY);
  center('Saturday 5 December 2026', 38, 24, INK, { bold: true });
  rule(MX, 66, CW, 2, INK);
  center('Coalition strikes back at the Houthis \u00b7 Fujian tunnel fire kills 26 \u00b7 Wall Street slides as Nvidia falls', 10.5, 71, INK, { italic: true });
  center('By the numbers \u2014 26 dead in Fujian \u00b7 950 rescued at Reko Diq \u00b7 1,146,474 Gambia voters \u00b7 NT$1.2 trillion Foxconn sales \u00b7 6,000 US jobs lost', 8.5, 84, INK);
  rule(MX, 96, CW, 1, LGREY);
  // timeline strip
  fillRect(MX, 100, CW, 30, CREAM);
  rule(MX, 100, CW, 1, INK); rule(MX, 130, CW, 1, INK);
  const cellW = CW / TIMELINE.length;
  TIMELINE.forEach((t, i) => {
    const cx = MX + i * cellW;
    if (i > 0) vline(cx, 102, 128, LGREY);
    drawText(cx + 5, 102, t[0] + ' UTC', 9, RED, { bold: true });
    drawText(cx + 5, 102, ' (' + t[2] + ')', 7, GREY);
    drawPara(cx + 5, 111, t[1], 7.5, cellW - 10, INK, 9.5);
  });
  // heroes
  HEROES.forEach((h, i) => drawHero(h, MX + i * 336, 324, 134));
  // secondary header
  drawText(MX, 346, 'More of the day \u2014 eleven stories in pictures', 11, INK, { bold: true });
  drawText(RX - textW('Stories 4\u201314', 9), 347, 'Stories 4\u201314', 9, GREY);
  const rows = [SECONDARY.slice(0, 6), SECONDARY.slice(6, 11)];
  rows.forEach((row, ri) => {
    const y0 = 360 + ri * 140;
    const n = row.length, gap = n === 6 ? 6 : 7.5;
    const w = (CW - (n - 1) * gap) / n;
    row.forEach((s, ci) => drawSecondary(s, MX + ci * (w + gap), w, y0));
  });
  // index
  let iy = 642;
  drawText(MX, iy, 'The day in brief \u2014 26 more stories', 11, INK, { bold: true });
  drawText(RX - textW('Stories 15\u201340', 9), iy + 1, 'Stories 15\u201340', 9, GREY);
  iy += 16;
  const colW = 486, colGap = 24;
  const idxStart = iy;
  let idxEnd = idxStart;
  [INDEX.slice(0, 13), INDEX.slice(13, 26)].forEach((col, ci) => {
    let yy = idxStart;
    for (const it of col) yy += drawIndexItem(it, MX + ci * (colW + colGap), yy, colW);
    idxEnd = Math.max(idxEnd, yy);
  });
  // map section (placed after index flow)
  const mapY = idxEnd + 14;
  drawText(MX, mapY - 14, 'Where the news happened \u2014 numbered pins mark the 14 pictured stories', 10, INK, { bold: true });
  drawMap(MX, mapY, 620, 124);
  const lx = MX + 636;
  drawText(lx, mapY, 'Stories by region', 9, INK, { bold: true });
  drawText(lx, mapY + 11, 'Middle East 8: 1, 15, 16, 29, 30, 31, 36, 37', 7.5, INK);
  drawText(lx, mapY + 20.5, 'Asia 6: 2, 4, 7, 20, 38, 40', 7.5, INK);
  drawText(lx, mapY + 30, 'North America 9: 3, 8, 11, 21, 22, 23, 24, 34, 35', 7.5, INK);
  drawText(lx, mapY + 39.5, 'Europe 10: 5, 13, 17, 18, 19, 25, 26, 27, 28, 32', 7.5, INK);
  drawText(lx, mapY + 49, 'Africa 3: 6, 9, 39 \u00b7 Latin America 3: 12, 14, 33 \u00b7 Oceania 1: 10', 7.5, INK);
  drawText(lx, mapY + 61, 'Markets at the close', 9, INK, { bold: true });
  MARKETS.forEach((m, i) => {
    const my = mapY + 71 + i * 8.5;
    drawText(lx, my, m[0], 7.5, INK);
    const chgC = m[1][0] === '-' ? RED : C('#1a7a3a');
    drawText(lx + 120, my, m[1], 7.5, chgC, { bold: true });
    drawText(lx + 360 - textW(m[2], 7.5), my, m[2], 7.5, INK);
  });
  // footer
  const fy = mapY + 138;
  if (fy + 67 > 1024) console.error('LAYOUT OVERFLOW: footer ends at ' + (fy + 67));
  rule(MX, fy, CW, 2, INK);
  drawPara(MX, fy + 6, 'CONFIRMED \u2014 two or more outlets.   OFFICIAL \u2014 on the record from an authority.   REPORTED \u2014 one outlet or monitor.   CLAIM \u2014 one side\u2019s word, unverified.', 7.5, CW, INK, 9.5);
  drawPara(MX, fy + 16, 'DATE CHECK \u2014 excluded as older news: US F-16 crash near Hormuz, first reported 4 Dec (WSJ, CNN) \u00b7 Sarov nuclear-centre blast, 5 killed (4 Dec) \u00b7 China\u2019s space-weapon test (Reuters exclusive, 4 Dec) \u00b7 Nvidia\u2019s late 10-Q filing (4 Dec) \u00b7 Papua unrest, 62 killed (Reuters, 4 Dec) \u00b7 Edmundo Gonz\u00e1lez returns to Venezuela (AP, 4 Dec).', 7.5, CW, INK, 9.5);
  drawPara(MX, fy + 35, 'Not yet: Gambia results due Sunday night \u00b7 Reko Diq hostages, rescue ongoing \u00b7 Nvidia 10-Q due 9 Dec \u00b7 Huang classified House hearing 10 Dec \u00b7 Belgium coalition talks Monday \u00b7 Foxconn December revenue 5 Jan.', 7.5, CW, INK, 9.5);
  drawText(MX, fy + 44, 'Sources consulted: Reuters \u00b7 AP \u00b7 AFP \u00b7 Xinhua \u00b7 CCTV \u00b7 Bloomberg \u00b7 TechCrunch \u00b7 OECD \u00b7 SPA \u00b7 Al Masirah \u00b7 AAP \u00b7 CNN \u00b7 Investing.com \u00b7 CNBC \u00b7 Barron\u2019s \u00b7 SEC filings', 7.5, GREY);
  rule(MX, fy + 54, CW, 1, LGREY);
  drawText(MX, fy + 59, 'Compiled from verified reporting on Saturday 5 December 2026 \u00b7 40 stories \u00b7 14 pictured \u00b7 The Saturday Edition \u00b7 make.fun news-image-20261205', 7.5, GREY);
  return { idxEnd };
}

// ---------- main ----------
function main() {
  const out = process.env.MAKEFUN_OUTPUT_DIR;
  if (!out) { console.error('MAKEFUN_OUTPUT_DIR is not set'); process.exit(1); }
  fs.mkdirSync(out, { recursive: true });
  drawPage();
  // box-downsample 2x -> 1x (anti-aliasing)
  const small = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const si = (y * W + x) * 3;
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++)
          sum += px[(((y * SS + dy) * W2 + (x * SS + dx)) * 3) + ch];
        small[si + ch] = Math.round(sum / (SS * SS));
      }
    }
  }
  const png = encodePNG(W, H, small);
  fs.writeFileSync(path.join(out, 'entry.png'), png);
  console.error('wrote ' + path.join(out, 'entry.png') + ' ' + png.length + ' bytes');
}
main();
