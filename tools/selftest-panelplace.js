'use strict';
// In-app self-test: a toolbar panel (History, Detected media, Downloads, Shields, menu) opens under the button that
// opened it, its right edge on the button's right edge, at a wide and a narrow window size.
const fs = require('fs');
const os = require('os');
const path = require('path');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-panelplace.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BUTTONS = { history: 'history-btn', media: 'media-btn', downloads: 'dl-btn', shields: 'shield-pill', menu: 'menu-btn' };

module.exports = async ({ app, chromeView, overlayView, getWindow }) => {
  const result = {};
  try {
    await sleep(2500);
    for (const width of [1400, 1000]) {
      getWindow().setContentSize(width, 800);
      await sleep(600);
      const rows = {};
      for (const [name, id] of Object.entries(BUTTONS)) {
        const btn = await chromeView.webContents.executeJavaScript(`(() => { const b = document.getElementById('${id}'); if (!b || !b.offsetParent) return null; b.click(); return Math.round(b.getBoundingClientRect().right); })()`);
        if (btn == null) { rows[name] = 'button hidden'; continue; }
        await sleep(500);
        const pop = await overlayView.webContents.executeJavaScript("(() => { const r = document.getElementById('pop').getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; })()");
        rows[name] = { button: btn, panelRight: pop.right, off: pop.right - btn, inside: pop.left >= 0 && pop.right <= width };
        await chromeView.webContents.executeJavaScript(`document.getElementById('${id}').click()`); // closes it again
        await sleep(300);
      }
      result['w' + width] = rows;
    }
    const rows = [...Object.values(result.w1400), ...Object.values(result.w1000)].filter((r) => typeof r === 'object');
    result.checked = rows.length;
    result.ok = rows.length >= 6 && rows.every((r) => Math.abs(r.off) <= 1 && r.inside);
  } catch (e) {
    result.error = String(e && e.stack || e);
  }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
