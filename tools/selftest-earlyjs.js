'use strict';
// In-app self-test (1.9.1 R04): ad-block scriptlets run before the page's own scripts, and once. Late scriptlets let
// YouTube's player hold a clicked video for up to 17 s. Element hiding (CSS) still works.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-earlyjs.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(150); } return null; };
// The page's first script records what the scriptlet had set by then.
// A strict CSP (no 'unsafe-eval'): the scriptlets must run anyway, as they did with the late path.
const PAGE = '<!doctype html><html><head><script>window.seenFirst = window.novadmEarly; window.seenChrome = typeof (window.chrome && window.chrome.loadTimes) + typeof (window.chrome && window.chrome.csi);</script></head><body><div class="ad-box">ad</div><p id=p>text</p></body></html>';

module.exports = async ({ app, browser, adblock, settings }) => {
  const result = {};
  try {
    result.ready = !!(await until(() => adblock.ready && adblock.engine, 90000));
    settings.set({ myFilters: 'localhost##+js(set, novadmEarly, 1)\nlocalhost##.ad-box' });
    adblock.applyMyFilters();
    const server = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "script-src 'self' 'unsafe-inline'" }); r.end(PAGE); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const tab = browser.tabs.get(browser.activeTab().id);
    // Count scriptlets sent the late way (after the page started), which must not happen in a tab any more.
    let late = 0;
    const exec = tab.wc.executeJavaScript.bind(tab.wc);
    tab.wc.executeJavaScript = (code, ...a) => { if (/scriptletGlobals/.test(code)) late++; return exec(code, ...a); };
    const loaded = new Promise((r) => tab.wc.once('did-finish-load', r));
    browser.navigate(tab.id, `http://localhost:${server.address().port}/`);
    await loaded;
    await sleep(1500);
    result.seenFirst = await exec('window.seenFirst');
    result.after = await exec('window.novadmEarly');
    result.adHidden = !!(await until(() => exec("getComputedStyle(document.querySelector('.ad-box')).display === 'none'"), 5000));
    result.textShown = await exec("getComputedStyle(document.getElementById('p')).display !== 'none'");
    result.late = late;
    result.seenChrome = await exec('window.seenChrome'); // 1.9.3: window.chrome as in Chrome, before the page's scripts
    result.pageEvalBlocked = await exec("(() => { try { eval('1'); return false; } catch { return true; } })()"); // the CSP is in force
    server.close();
    result.ok = result.ready && result.seenFirst === 1 && result.after === 1 && result.adHidden && result.textShown && late === 0 && result.pageEvalBlocked && result.seenChrome === 'functionfunction';
  } catch (e) { result.error = String(e && e.stack || e); }
  fs.writeFileSync(OUT, JSON.stringify(result));
  app.exit(0);
};
