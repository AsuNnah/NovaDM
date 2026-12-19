'use strict';
// Draws the NovaDM icon (Track N: a white N with a blue block on a dark tile) and writes assets/icon.png (512 px) and
// assets/icon.ico (16-256 px, PNG-compressed entries). The private window's icon (assets/icon-private.*) is the same
// mark in one colour on a light tile, the way a private window swaps the frame's light and dark.
const fs = require('fs');
const path = require('path');
const { encode } = require('./png');

const SS = 8; // supersampling per axis for anti-aliasing
// Each size is drawn on its own pixel grid, so the uprights and the block stay sharp (the same shapes as src/ui/ui.js).
const GRID = {
  16: { n: [[2, 14], [2, 2], [5, 2], [11, 9.5], [11, 5], [14, 5], [14, 14], [11, 14], [5, 6.5], [5, 14]], cut: 6, block: [10, 2, 14, 5], r: 3 },
  32: { n: [[5, 27], [5, 5], [10, 5], [22, 20], [22, 10], [27, 10], [27, 27], [22, 27], [10, 12], [10, 27]], cut: 12, block: [19, 5, 27, 10], r: 6 },
  48: { n: [[8, 40], [8, 8], [15, 8], [33, 30], [33, 16], [40, 16], [40, 40], [33, 40], [15, 18], [15, 40]], cut: 19, block: [29, 8, 40, 16], r: 9 },
};
const inside = (poly, x, y) => poly.reduce((hit, [ax, ay], i) => {
  const [bx, by] = poly[(i + poly.length - 1) % poly.length];
  return (ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !hit : hit;
}, false);
function inTile(x, y, g, r) {
  const cx = Math.max(r, Math.min(g - r, x)); const cy = Math.max(r, Math.min(g - r, y));
  return Math.hypot(x - cx, y - cy) <= r;
}

function pixelAt(size, priv) {
  const g = size < 24 ? 16 : size < 40 ? 32 : 48;
  const { n, cut, block: [x0, y0, x1, y1], r } = GRID[g];
  const shape = priv ? n.map(([x, y], i) => (i === 4 || i === 5 ? [x, cut] : [x, y])) : n; // one colour: a gap under the block
  const [tile, ink, blue] = priv ? [[243, 243, 243], [27, 27, 27], [27, 27, 27]] : [[27, 27, 27], [255, 255, 255], [96, 205, 255]];
  return (px, py) => {
    const sum = [0, 0, 0]; let cov = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const x = ((px + (sx + 0.5) / SS) * g) / size; const y = ((py + (sy + 0.5) / SS) * g) / size;
      if (!inTile(x, y, g, r)) continue;
      cov++;
      const c = x >= x0 && x < x1 && y >= y0 && y < y1 ? blue : inside(shape, x, y) ? ink : tile;
      for (let i = 0; i < 3; i++) sum[i] += c[i];
    }
    return cov ? [...sum.map((v) => Math.round(v / cov)), Math.round((cov / (SS * SS)) * 255)] : [0, 0, 0, 0];
  };
}

function render(size, priv = false) { return encode(size, size, pixelAt(size, priv)); }

function ico(pngs) {
  // ICONDIR + ICONDIRENTRY[n] + PNG payloads.
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size;
    e[2] = 0; e[3] = 0; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

const outDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), render(512));
const sizes = [16, 24, 32, 48, 64, 128, 256];
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico(sizes.map((s) => ({ size: s, data: render(s) }))));
fs.writeFileSync(path.join(outDir, 'icon-private.png'), render(512, true));
fs.writeFileSync(path.join(outDir, 'icon-private.ico'), ico(sizes.map((s) => ({ size: s, data: render(s, true) }))));
console.log('wrote assets/icon.png, icon.ico, icon-private.png and icon-private.ico');
