'use strict';
// In-app self-test for 1.10.5: the page size in the address bar (shown while it isn't 100 %), its panel with −, + and
// Reset, and that it goes away again. Pictures of both go to the temp folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-zoom.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(50); } return null; };

module.exports = async ({ app, browser, chromeView, overlayView }) => {
  const result = {};
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<title>${req.url}</title>page`); });
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const at = (p, host = '127.0.0.1') => `http://${host}:${server.address().port}${p}`;
    const bar = (js) => chromeView.webContents.executeJavaScript(js);
    const panel = (js) => overlayView.webContents.executeJavaScript(js);
    const shown = () => bar("document.getElementById('zoom-pill').offsetParent ? document.getElementById('zoom-value').textContent : ''");
    const id = browser.createTab({ url: at('/a'), win: 'normal' });
    await until(() => browser.tabs.get(id).title === '/a');
    result.hiddenAt100 = await shown();
    browser.zoom(browser.tabs.get(id), 'zoom-in');
    result.afterKey = await until(shown);
    await bar("document.getElementById('zoom-pill').click()");
    const value = () => panel("(document.querySelector('.zoom b') || {}).textContent || ''");
    result.inPanel = await until(value);
    result.resetHasFocus = await until(() => panel("document.activeElement.textContent === 'Reset'"));
    await panel("document.querySelector('.zoom [title^=Larger]').click()");
    result.larger = await until(async () => (await value()) === '120%' && (await shown()) === '120%');
    result.place = await panel("(() => { const r = document.getElementById('pop').getBoundingClientRect(); return { left: r.left, right: innerWidth - r.right, wide: document.querySelector('.zoom').scrollWidth <= document.querySelector('.zoom').clientWidth }; })()");
    fs.writeFileSync(path.join(os.tmpdir(), 'novadm-zoom-bar.png'), (await chromeView.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(os.tmpdir(), 'novadm-zoom-panel.png'), (await overlayView.webContents.capturePage()).toPNG());
    await panel("document.querySelector('.zoom [title^=Smaller]').click()");
    result.smaller = await until(async () => (await value()) === '110%');
    // Another tab of the same site has the same size; another site has its own.
    const same = browser.createTab({ url: at('/b'), win: 'normal' }); await until(() => browser.tabs.get(same).title === '/b');
    result.sameSite = await until(async () => (await shown()) === '110%');
    const other = browser.createTab({ url: at('/c', 'localhost'), win: 'normal' }); await until(() => browser.tabs.get(other).title === '/c');
    result.otherSite = await until(async () => (await shown()) === '');
    browser.selectTab(id); await until(async () => (await shown()) === '110%');
    await bar("document.getElementById('zoom-pill').click()"); await until(value);
    await panel("[...document.querySelectorAll('.zoom button')].at(-1).click()");
    result.reset = await until(async () => (await value()) === '100%' && (await shown()) === '100%' && browser.tabs.get(id).wc.getZoomLevel() === 0);
    result.goesAway = await until(async () => (await shown()) === '');
    result.ok = result.hiddenAt100 === '' && result.afterKey === '110%' && result.inPanel === '110%' && result.place.wide && !!(result.resetHasFocus && result.larger && result.smaller && result.sameSite !== null && result.otherSite && result.reset && result.goesAway);
  } catch (err) { result.error = String((err && err.stack) || err); }
  server.close();
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(result.ok ? 0 : 1);
};
