'use strict';
// In-app self-test (1.11.1): the open list of a dropdown has room left and right of its words and round corners, lies
// inside the window, and choosing with the mouse and the keyboard works. Also the six settings that got a control.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { finish } = require('./in-app');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-dropdown.json');
const SHOTS = process.env.NOVADM_SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async ({ app, browser, settings, chromeView, overlayView }) => {
  const result = { checks: {} };
  const c = result.checks;
  let server;
  try {
    const open = async (url) => { const id = browser.createTab({ url }); browser.selectTab(id); await sleep(1800); return browser.tabs.get(id).wc; };
    const shot = async (wc, name) => { if (SHOTS) fs.writeFileSync(path.join(SHOTS, name), (await wc.capturePage()).toPNG()); };
    const show = (wc, id) => wc.executeJavaScript(`document.getElementById('${id}').showPicker(); new Promise((r) => setTimeout(r, 300))`, true);
    const look = (wc, id) => wc.executeJavaScript(`(() => {
      const s = document.getElementById('${id}'); const p = getComputedStyle(s, '::picker(select)');
      const os = [...s.options].map((o) => { const r = o.getBoundingClientRect(); const t = document.createRange(); t.selectNodeContents(o); const w = t.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, before: w.left - r.left, after: r.right - w.right }; });
      return { radius: parseFloat(p.borderTopLeftRadius), moves: p.animationName, open: s.matches(':open'), line: os[0].l + os[0].before - s.getBoundingClientRect().left - parseFloat(getComputedStyle(s).paddingLeft) - s.clientLeft, before: Math.min(...os.map((o) => o.before)), after: Math.min(...os.map((o) => o.after)),
        inside: os.every((o) => o.l >= 0 && o.r <= innerWidth) && os[0].t >= 0 && os[os.length - 1].b <= innerHeight, second: { x: os[1].l + 30, y: (os[1].t + os[1].b) / 2 } };
    })()`);

    const dl = await open('novadm://downloads');
    await show(dl, 'afterAllDone');
    const d = await look(dl, 'afterAllDone'); result.downloads = d;
    await shot(dl, 'downloads.png');
    c.roomAtTheSides = d.open && d.before >= 10 && d.after >= 10;
    c.roundCorners = d.radius >= 6;
    c.wordsLineUp = Math.abs(d.line) <= 1;
    c.insideTheWindow = d.inside;
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) dl.sendInputEvent({ type, x: Math.round(d.second.x), y: Math.round(d.second.y), button: 'left', clickCount: 1 });
    await sleep(500);
    c.mouseChooses = await dl.executeJavaScript("(() => { const s = document.getElementById('afterAllDone'); return s.selectedIndex === 1 && !s.matches(':open'); })()");
    await dl.executeJavaScript("(() => { const s = document.getElementById('afterAllDone'); s.value = 'nothing'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");

    const st = await open('novadm://settings');
    const section = (n) => st.executeJavaScript(`document.querySelector('[data-section="${n}"]').click(); new Promise((r) => setTimeout(r, 300))`);
    await section('downloads'); await show(st, 'maxActive');
    const s = await look(st, 'maxActive'); result.settings = s; await shot(st, 'settings.png');
    c.settingsLikeDownloads = s.radius === d.radius && s.moves === d.moves && s.before === d.before && s.inside && Math.abs(s.line) <= 1;
    const was = settings.get('maxActive');
    for (const keyCode of ['Down', 'Return']) { st.sendInputEvent({ type: 'keyDown', keyCode }); if (keyCode === 'Return') st.sendInputEvent({ type: 'char', keyCode: '\r' }); st.sendInputEvent({ type: 'keyUp', keyCode }); await sleep(200); }
    await sleep(300);
    c.keyboardChooses = settings.get('maxActive') === was + 1;

    const type = (id, v) => st.executeJavaScript(`(() => { const e = document.getElementById('${id}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); return new Promise((r) => setTimeout(() => r(e.value), 400)); })()`);
    const saved = {};
    for (const [id, v] of [['retries', '7'], ['retryDelaySec', '4'], ['timeoutSec', '45'], ['minSplitKB', '1024'], ['torrentPort', '51413']]) { await type(id, v); saved[id] = settings.get(id) === Number(v); }
    await type('homepage', 'example.org'); saved.homepage = settings.get('homepage') === 'https://example.org';
    result.saved = saved; c.sixSettingsSave = Object.values(saved).every(Boolean);
    c.badPortRefused = await type('torrentPort', '80') === '51413' && settings.get('torrentPort') === 51413;
    c.emptyHomeIsNewTab = await type('homepage', '') === '' && settings.get('homepage') === 'novadm://newtab';
    await st.executeJavaScript("document.getElementById('retries').scrollIntoView({ block: 'center' })"); await sleep(200); await shot(st, 'tries.png');

    // In a panel (Grab page content): the arrows choose, Escape closes the list and the panel stays.
    server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>x</title><img src="/a.png" width="400" height="400">'); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    await open(`http://127.0.0.1:${server.address().port}/`);
    await chromeView.webContents.executeJavaScript("document.querySelector('[title*=Grab]').click()"); await sleep(1000);
    const p = overlayView.webContents; p.focus();
    await p.executeJavaScript("window.sel = document.querySelectorAll('select')[1]; sel.focus(); sel.showPicker()", true); await sleep(300);
    const state = () => p.executeJavaScript("({ list: document.querySelector('select:open') != null, panel: !pop.hidden, at: document.activeElement.tagName === 'OPTION' ? document.activeElement.index : -1 })");
    const key = async (keyCode) => { p.sendInputEvent({ type: 'keyDown', keyCode }); p.sendInputEvent({ type: 'keyUp', keyCode }); await sleep(300); return state(); };
    c.openListIsNotRedrawn = await p.executeJavaScript("(() => { const was = current; current = 'media'; const b = busy(); current = was; return b; })()");
    const k = result.panel = [await state(), await key('Up'), await key('Escape')];
    c.arrowsInAPanel = k[0].list && k[1].list && k[1].at === k[0].at - 1;
    c.escapeClosesOnlyTheList = !k[2].list && k[2].panel;
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  finish(app, OUT, result, { checks: c, server });
};
