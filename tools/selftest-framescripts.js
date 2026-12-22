'use strict';
// In-app self-test (1.10.6): ad-block scriptlets also run in embedded frames, before the frame's own scripts and once.
// A site exception in Guard is decided by the page in the tab: it covers the page's frames, and a frame's own site doesn't count.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-framescripts.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(150); } return null; };

module.exports = async ({ app, browser, adblock, settings }) => {
  const result = {};
  let server;
  try {
    result.ready = !!(await until(() => adblock.ready && adblock.engine, 90000));
    settings.set({ myFilters: 'localhost##+js(set, novadmFrame, 1)\n127.0.0.1##+js(set, novadmTop, 1)' });
    adblock.applyMyFilters();
    server = http.createServer((q, r) => {
      r.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "script-src 'self' 'unsafe-inline'" });
      r.end(q.url.startsWith('/frame')
        ? '<!doctype html><script>window.first = window.novadmFrame;</script>'
        : `<!doctype html><script>window.first = window.novadmTop;</script><iframe src="http://localhost:${server.address().port}/frame"></iframe>`);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const tab = browser.tabs.get(browser.activeTab().id);
    let late = 0;
    const exec = tab.wc.executeJavaScript.bind(tab.wc);
    tab.wc.executeJavaScript = (code, ...a) => { if (/scriptletGlobals/.test(code)) late++; return exec(code, ...a); };
    const visit = async (whitelist) => {
      settings.set({ adblockWhitelist: whitelist });
      const loaded = new Promise((r) => tab.wc.once('did-finish-load', r));
      browser.navigate(tab.id, `http://127.0.0.1:${server.address().port}/?${Date.now()}`);
      await loaded; await sleep(1500);
      const frame = tab.wc.mainFrame.frames[0];
      return { top: await exec('window.first'), frame: await frame.executeJavaScript('window.first') };
    };
    result.on = await visit([]);
    result.pageExcepted = await visit(['127.0.0.1']);
    result.frameSiteExcepted = await visit(['localhost']);
    result.late = late;
    const same = (a, top, frame) => a.top === top && a.frame === frame;
    result.ok = result.ready && late === 0 && same(result.on, 1, 1) && same(result.frameSiteExcepted, 1, 1)
      && result.pageExcepted.top == null && result.pageExcepted.frame == null;
  } catch (e) { result.error = String(e && e.stack || e); }
  if (server) server.close();
  fs.writeFileSync(OUT, JSON.stringify(result));
  app.exit(0);
};
