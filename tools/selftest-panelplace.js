'use strict';
// In-app self-test: a toolbar panel (History, Detected media, Downloads, Shields, menu) opens under the button that
// opened it, its right edge on the button's right edge, at a wide and a narrow window size; also when opened without a
// click (the ☰ menu, a shortcut: no button position is sent), and after the window is resized while it is open.
// The Downloads panel closes when another tab is selected.
const fs = require('fs');
const os = require('os');
const path = require('path');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-panelplace.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// How far each panel's right edge sits from its button, as in the 1.10.0 design (panel.js PLACE).
const DX = { history: 0, media: 4, downloads: -6, shields: -27, menu: -7 };
const BUTTONS = { history: 'history-btn', media: 'media-btn', downloads: 'dl-btn', shields: 'shield-pill', menu: 'menu-btn' };

module.exports = async ({ app, chromeView, overlayView, getWindow, ipc, browser }) => {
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
        rows[name] = { button: btn, panelRight: pop.right, off: pop.right - btn - DX[name], inside: pop.left >= 0 && pop.right <= width };
        await chromeView.webContents.executeJavaScript(`document.getElementById('${id}').click()`); // closes it again
        await sleep(300);
      }
      result['w' + width] = rows;
    }
    const popRight = () => overlayView.webContents.executeJavaScript("Math.round(document.getElementById('pop').getBoundingClientRect().right)");
    const btnRight = (id) => chromeView.webContents.executeJavaScript(`Math.round(document.getElementById('${id}').getBoundingClientRect().right)`);
    // Opened the way the ☰ menu and the shortcuts open it (no button position from the toolbar).
    getWindow().setContentSize(1400, 800); await sleep(600);
    const noClick = {};
    for (const [name, id] of [['history', 'history-btn'], ['media', 'media-btn'], ['downloads', 'dl-btn']]) {
      ipc['panel.open']({ name }); await sleep(600);
      noClick[name] = { off: (await popRight()) - (await btnRight(id)) - DX[name] };
      ipc['panel.close'](); await sleep(300);
    }
    result.noClick = noClick;
    // Resized while open: still under the button.
    await chromeView.webContents.executeJavaScript("document.getElementById('dl-btn').click()"); await sleep(600);
    getWindow().setContentSize(1000, 800); await sleep(900);
    result.afterResize = { off: (await popRight()) - (await btnRight('dl-btn')) - DX.downloads };
    // Another tab selected: the Downloads panel closes.
    const other = browser.createTab({ url: 'about:blank', background: true });
    await sleep(300);
    browser.selectTab(other); await sleep(700);
    result.closedOnTabSwitch = !overlayView.getVisible();
    // 1.9.1 (owner: "the download list and the page's download list still carry to the next tab"): every panel,
    // and a tab switched the way people do it: a mouse click on the tab strip, and Ctrl+Tab.
    const first = browser.activeTab().id;
    const tabCenter = (id) => chromeView.webContents.executeJavaScript(`(() => { const r = document.querySelector('.tab[data-id="${id}"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    const click = async (wc, p) => { wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 }); };
    result.switches = {};
    for (const name of ['media', 'downloads', 'shields', 'history']) {
      for (const how of ['click', 'ctrl-tab']) {
        ipc['panel.open']({ name }); await sleep(600);
        const was = browser.activeTab().id; const target = was === first ? other : first;
        if (how === 'click') {
          const p = await tabCenter(target);
          // A click on the strip lands on whichever view is on top there: the overlay when it covers the window.
          await click(overlayView.getVisible() && overlayView.getBounds().y <= p.y ? overlayView.webContents : chromeView.webContents, p);
          await sleep(300);
          if (browser.activeTab().id === was) { await click(chromeView.webContents, p); } // the first click only closed the panel
        } else {
          const wc = overlayView.getVisible() ? overlayView.webContents : chromeView.webContents;
          wc.focus(); wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['control'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: ['control'] });
        }
        await sleep(700);
        result.switches[`${name}-${how}`] = { switched: browser.activeTab().id !== was, closed: !overlayView.getVisible() };
        ipc['panel.close'](); await sleep(300);
      }
    }
    const rows = [...Object.values(result.w1400), ...Object.values(result.w1000), ...Object.values(noClick), result.afterResize].filter((r) => typeof r === 'object');
    result.checked = rows.length;
    result.ok = rows.length >= 10 && rows.every((r) => Math.abs(r.off) <= 1 && r.inside !== false) && result.closedOnTabSwitch
      && Object.values(result.switches).every((s) => !s.switched || s.closed);
  } catch (e) {
    result.error = String(e && e.stack || e);
  }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
