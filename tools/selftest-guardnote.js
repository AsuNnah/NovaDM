'use strict';
// In-app self-test (1.11.0): switching Guard for a site reloads the page and the Guard panel says that one more reload may
// be needed (some sites remember their ad-block verdict for a while). A made-up local page.
const os = require('os');
const path = require('path');
const http = require('http');
const { finish } = require('./in-app');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-guardnote.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };

module.exports = async ({ app, browser, chromeView, overlayView }) => {
  const result = { checks: {} };
  const c = result.checks;
  let server;
  try {
    server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>G</title>hi'); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const id = browser.createTab({ url: `http://127.0.0.1:${server.address().port}/` });
    await until(async () => browser.tabs.get(id).title === 'G');
    browser.selectTab(id);
    const p = overlayView.webContents;
    await chromeView.webContents.executeJavaScript("document.getElementById('shield-pill').click()");
    c.panelOpen = !!(await until(() => p.executeJavaScript("current === 'shields' && !!content.querySelector('[data-k=\"shields.toggleSite\"]')")));
    c.noNoteBefore = !(await p.executeJavaScript("!!content.querySelector('[data-k=\"reloadAgain\"]')"));
    await p.executeJavaScript("content.querySelector('[data-k=\"shields.toggleSite\"]').click()");
    result.note = await until(() => p.executeJavaScript("(content.querySelector('[data-k=\"reloadAgain\"]') || {}).textContent || ''"));
    c.noteAfterSwitch = /reload once more/.test(result.note || '');
  } catch (e) { result.fatal = String(e && e.stack || e); }
  finish(app, OUT, result, { checks: c, server });
};
