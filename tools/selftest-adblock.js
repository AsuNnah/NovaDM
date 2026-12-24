'use strict';
// In-app self-test: the ad blocker inside the running app, judged by what reaches a server. tools/qc-blocker.js checks the
// lists with an engine of its own, so a blocker that is no longer connected to the browser would pass there.
// The app runs twice on one profile: the first start saves a small list, the second one loads it the way every start does.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
const { finish } = require('./in-app');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-adblock.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
const N = 10;
// /ad-rr-: blocked by a list, and given a stand-in by a redirect-rule line as owners write them for a site that checks.
const RULES = '/ad-img-\n/ad-frame$subdocument\n/ad-ws$websocket\n/ad-swap.js$script,redirect=noop.js\n127.0.0.1##.promo\n/ad-rr-$xhr\n*$script,xhr,redirect-rule=noop.js,domain=127.0.0.1';
const NOOP = JSON.stringify({ redirects: [{ name: 'noop.js', aliases: [], body: 'window.swapped = 1;', contentType: 'application/javascript' }], scriptlets: [] });
const images = Array.from({ length: N }, (_, i) => `<img src="/ad-img-${i}.gif"><img src="/ok-img-${i}.gif">`).join('');
const PAGES = {
  '/images': `<!doctype html><title>images</title>${images}`,
  '/other': `<!doctype html><title>other</title><p class="promo">promo</p><p class="text">text</p><script src="/ad-swap.js"></script>
    <iframe src="/ad-frame"></iframe><iframe src="/ok-frame"></iframe>
    <script>for (const p of ['ad', 'ok']) new WebSocket('ws://' + location.host + '/' + p + '-ws');
    // A site's detector asks again with fetch(): no-cors, and HEAD. A refused one tells it ads are blocked.
    window.fetched = Promise.all([fetch('/ad-rr-1.js', { mode: 'no-cors' }), fetch('/ad-rr-2.js', { method: 'HEAD' })]).then(() => true, () => false);</script>`,
};

module.exports = async ({ app, browser, adblock }) => {
  const result = { checks: {} };
  const c = result.checks;
  if (process.env.ADBLOCK_PHASE === '1') {
    // A new profile downloads the lists and writes them to this same file in the background, once they are built
    // (adblockUpdatedAt changes then). Written during or after the test's own, the second start got the real lists: on
    // Windows 3 of 4 runs on 2026-12-23/24. Offline that write never comes, so wait at most 90 s.
    await until(() => adblock.ready, 30000);
    const first = adblock.settings.data.adblockUpdatedAt;
    c.listsWritten = !!(await until(() => adblock.settings.data.adblockUpdatedAt !== first, 90000));
    const engine = ElectronBlocker.parse(RULES); engine.updateResources(NOOP, 'test');
    fs.writeFileSync(adblock.cachePath, engine.serialize());
    c.saved = true;
    return finish(app, OUT, result, { checks: { saved: c.saved } }); // listsWritten is only noted: offline it is false
  }
  let server;
  try {
    c.ready = !!(await until(() => adblock.ready && adblock.engine, 30000));
    let got = [];
    server = http.createServer((q, r) => { got.push(q.url); r.writeHead(200, { 'Content-Type': PAGES[q.url] ? 'text/html' : 'image/gif', 'Cache-Control': 'no-store' }); r.end(PAGES[q.url] || ''); });
    server.on('upgrade', (q, s) => { got.push(q.url); s.destroy(); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const reached = (start) => got.filter((u) => u.startsWith(start)).length;
    /** Opens a page in a new tab: { tab, ads and normal addresses that reached the server }. */
    const visit = async (page, incognito = false) => {
      got = [];
      const id = browser.createTab({ url: base + page, incognito });
      const tab = await until(() => { const t = browser.tabs.get(id); return t && t.wc && !t.wc.isLoading() && got.includes(page) ? t : null; });
      await until(() => reached('/ok-') >= (page === '/images' ? N : 2)); await sleep(700); // an ad that gets through may come last
      return { id, tab, ads: reached('/ad-'), ok: reached('/ok-') };
    };
    const seen = (name, v, ads) => { result[name] = `${v.ads} ads and ${v.ok} normal requests arrived, ${adblock.count(v.tab.wcId)} counted`; c[name] = v.ads === ads && v.ok === N && adblock.count(v.tab.wcId) === N - ads; };

    seen('blocked', await visit('/images'), 0);
    const priv = await visit('/images', true); seen('blockedInPrivate', priv, 0); browser.closeTab(priv.id);

    const o = await visit('/other');
    const js = (code) => o.tab.wc.executeJavaScript(code);
    result.other = got.filter((u) => u !== '/other');
    c.frame = !got.includes('/ad-frame') && got.includes('/ok-frame');
    c.webSocket = !got.includes('/ad-ws') && got.includes('/ok-ws');
    c.replaced = !got.includes('/ad-swap.js') && await js('window.swapped === 1');
    c.hidden = !!(await until(() => js("getComputedStyle(document.querySelector('.promo')).display === 'none'"), 5000));
    c.textShown = await js("getComputedStyle(document.querySelector('.text')).display !== 'none'");
    c.fetchAnswered = await js('window.fetched') && !got.some((u) => u.startsWith('/ad-rr-'));

    adblock.setSiteEnabled(base, false);
    seen('guardOffForSite', await visit('/images'), N);
    adblock.setSiteEnabled(base, true);
    seen('guardOnAgain', await visit('/images'), 0);
  } catch (e) { result.fatal = String(e && e.stack || e); }
  finish(app, OUT, result, { checks: c, server });
};
