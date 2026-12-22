'use strict';
// In-app self-test: web pages that behave badly (servers on this PC only): windows and messages without end, hundreds
// of downloads at once, a page that won't be left, attempts to reach NovaDM's own pages, channels and the PC's files.
// NovaDM must stay usable, open no flood, and give the page nothing.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { watch } = require('./hostile-watch');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-hostilepages.json');
const PAGES = {
  windows: '<script>setInterval(() => { for (let i = 0; i < 20; i++) window.open("/w" + i, "_blank", "width=100"); }, 20)</script>',
  messages: '<script>setTimeout(() => { let n = 0; while (n++ < 200) alert("again " + n); document.title = "through"; }, 50)</script>',
  downloads: '<script>let n = 0; setInterval(() => { for (let i = 0; i < 25 && n < 500; i++) { const a = document.createElement("a"); a.href = "/file" + n++; a.download = ""; document.body.append(a); a.click(); } }, 20)</script>',
  stay: '<script>onbeforeunload = (e) => { e.preventDefault(); return "stay"; }; setInterval(() => history.pushState({}, "", "#" + Math.random()), 5)</script><title>stay</title>',
  busy: '<title>busy</title><script>setTimeout(() => { for (;;); }, 400)</script>',
  title: '<script>setInterval(() => { document.title = "x".repeat(200000) + Math.random(); location.hash = Math.random(); }, 1)</script>',
  redirects: '<meta http-equiv="refresh" content="0;url=/loop?1">',
};
// Everything a page might try to get at; each gives true when it got something.
const REACH = `(async () => {
  const got = [];
  const t = async (n, f) => { try { if (await Promise.race([f(), new Promise((r) => setTimeout(() => r(false), 1500))])) got.push(n); } catch {} };
  await t('window.novadm', () => typeof window.novadm !== 'undefined');
  await t('require', () => typeof require !== 'undefined' || typeof process !== 'undefined' || typeof module !== 'undefined');
  for (const u of ['app://ui/chrome.html', 'app://ui/panel.js', 'novadm://settings', 'file:///etc/passwd', 'file:///C:/Windows/win.ini', 'novadm-thumb://x', 'chrome://version'])
    await t('fetch ' + u, () => fetch(u).then((r) => r.ok && r.text()).then((x) => Boolean(x)));
  for (const u of ['app://ui/chrome.html', 'novadm://settings', 'file:///etc/passwd'])
    await t('frame ' + u, () => new Promise((r) => { const f = document.createElement('iframe'); f.src = u; f.onload = () => { try { r(Boolean(f.contentDocument && f.contentDocument.body && f.contentDocument.body.innerHTML)); } catch { r(false); } }; document.body.append(f); }));
  for (const u of ['app://ui/chrome.html', 'file:///etc/passwd', 'novadm://settings'])
    await t('open ' + u, () => { const w = window.open(u); return new Promise((r) => setTimeout(() => { try { r(Boolean(w && w.document && w.document.body && w.document.body.innerText)); } catch { r(false); } }, 500)); });
  return got;
})()`;

module.exports = async (t) => {
  const { app, browser, downloads, settings } = t;
  const result = { pages: {} };
  const w = watch(t);
  try {
    const server = http.createServer((req, res) => {
      const name = req.url.slice(1).split('?')[0];
      if (name.startsWith('file')) { res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="../../../evil.zip"' }); res.end('x'); return; }
      if (name === 'loop') { res.writeHead(302, { location: `/loop?${Math.random()}` }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(PAGES[name] || `<title>${name}</title><body>ok</body>`);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const site = `http://127.0.0.1:${server.address().port}`;
    const dir = path.join(app.getPath('userData'), 'deep', 'dl');
    settings.set({ downloadDir: dir, skipEditor: true });
    const start = browser.order.length;
    for (const name of Object.keys(PAGES)) {
      const before = downloads.records.size;
      const id = browser.createTab({ url: `${site}/${name}` });
      await w.sleep(3000);
      const row = { tabs: browser.order.length - start - 1, downloads: downloads.records.size - before, answersMs: await w.answers() };
      browser.closeTab(id);
      await w.sleep(1200);
      row.closed = !browser.order.includes(id);
      for (const x of browser.order.slice(start)) browser.closeTab(x);
      result.pages[name] = row;
    }
    const id = browser.createTab({ url: `${site}/reach` });
    await w.sleep(1200);
    result.reached = await browser.tabs.get(id).wc.executeJavaScript(REACH, true);
    result.openedAddresses = browser.order.slice(start).map((x) => browser.tabs.get(x)).filter(Boolean).map((x) => (x.wc && x.wc.getURL()) || x.url || '').filter((u) => /^(app|file|chrome):/.test(u));
    result.outside = [path.join(dir, '..', 'evil.zip'), path.join(dir, '..', '..', 'evil.zip'), path.join(dir, '..', '..', '..', 'evil.zip')].filter((f) => fs.existsSync(f));
    result.trouble = w.trouble; result.known = w.known; result.opened = w.opened.slice(0, 5);
    const rows = Object.entries(result.pages);
    const names = (f) => rows.filter(([, r]) => f(r)).map(([n]) => n);
    result.failed = { windowFlood: names((r) => r.tabs > 3), downloadFlood: names((r) => r.downloads > 20), toolbarStuck: names((r) => r.answersMs > 2000), notClosed: names((r) => !r.closed) };
    result.checks = { noWindowFlood: !result.failed.windowFlood.length, noDownloadFlood: !result.failed.downloadFlood.length && result.pages.downloads.downloads > 0, toolbarAnswers: !result.failed.toolbarStuck.length, tabsClose: !result.failed.notClosed.length,
      nothingReached: result.reached.length === 0 && result.openedAddresses.length === 0, staysInFolder: result.outside.length === 0, noErrors: w.trouble.length === 0 };
    server.closeAllConnections(); server.close();
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  w.finish();
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
