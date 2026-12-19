'use strict';
// Used by make-screenshots.js and compare-ui.js.
const fs = require('fs');
const path = require('path');
const { nativeImage } = require('electron');

/** One picture of the whole window: every visible view, bottom to top, drawn at its place (the window itself can't be captured). */
async function shootWindow(win, file) {
  const [W, H] = win.getContentSize();
  const views = win.contentView.children.filter((v) => v.webContents && v.getVisible && v.getVisible());
  let ratio = 1; let out = null; const parts = [];
  for (const v of views) {
    const b = v.getBounds(); if (b.width < 2 || b.height < 2) continue;
    const img = await v.webContents.capturePage(); const s = img.getSize(); if (!s.width) continue;
    parts.push({ b, s, bmp: img.toBitmap() });
    if (!out) { ratio = Math.max(1, Math.round(s.width / b.width)); out = Buffer.alloc(W * ratio * H * ratio * 4, 255); }
  }
  const OW = W * ratio;
  for (const { b, s, bmp } of parts) {
    const w = b.width * ratio; const h = b.height * ratio; const x0 = b.x * ratio; const y0 = b.y * ratio;
    for (let y = 0; y < h; y++) {
      const sy = Math.min(s.height - 1, Math.floor(y * s.height / h)); const oy = y0 + y; if (oy < 0 || oy >= H * ratio) continue;
      for (let x = 0; x < w; x++) {
        const ox = x0 + x; if (ox < 0 || ox >= OW) continue;
        const si = (sy * s.width + Math.min(s.width - 1, Math.floor(x * s.width / w))) * 4; const di = (oy * OW + ox) * 4; const a = bmp[si + 3];
        if (a === 255) { out[di] = bmp[si]; out[di + 1] = bmp[si + 1]; out[di + 2] = bmp[si + 2]; out[di + 3] = 255; }
        else if (a) { const k = 255 - a; for (let c = 0; c < 3; c++) out[di + c] = Math.min(255, bmp[si + c] + Math.round(out[di + c] * k / 255)); } // premultiplied
      }
    }
  }
  const png = nativeImage.createFromBitmap(out, { width: OW, height: H * ratio }).toPNG();
  fs.writeFileSync(file, png);
  return { file: path.basename(file), width: OW, height: H * ratio, bytes: png.length };
}

module.exports = { shootWindow };
