'use strict';
// In-app self-test (1.10.7, #282): a site extension's sandbox page always opens, also when several pages finish loading at once.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const v8 = require('v8');
const vm = require('vm');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async ({ app, siteExt, browser, media }) => {
  const result = { errors: {} };
  v8.setFlagsFromString('--expose-gc'); const gc = vm.runInNewContext('gc');
  const cleaning = setInterval(gc, 20); // whatever nothing refers to goes at once, not some time later
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-ext-'));
    fs.writeFileSync(path.join(dir, 'novadm-extension.json'), JSON.stringify({ name: 'Made up', version: '1.0', matches: ['http://127.0.0.1/*'], script: 'index.js' }));
    fs.writeFileSync(path.join(dir, 'index.js'), "novadm.onResolve((page) => [{ url: page.url + '/a.bin', name: 'a.bin', kind: 'file' }]);");
    siteExt.confirm = async () => true; // the real dialog is skipped in the test
    await siteExt.installFromFolder(dir);
    let found = 0;
    const one = async (i) => { for (const r of await siteExt.resolvePage({ url: `http://127.0.0.1/${i}`, title: '' })) { found += r.items.length; if (r.error) result.errors[r.error] = (result.errors[r.error] || 0) + 1; } };
    const alone = 10; const together = 20;
    for (let i = 0; i < alone; i++) await one(i);
    result.alone = found;
    for (let i = 0; i < together; i += 4) await Promise.all([0, 1, 2, 3].map(async (k) => { await new Promise((r) => setTimeout(r, k * 15)); await one(i + k); }));
    result.together = found - result.alone;
    clearInterval(cleaning);
    // A page that keeps reloading while its extension is slow: one run at a time, and the last page is still read.
    const srv = http.createServer((_q, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<title>x</title>'); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}/`;
    const real = siteExt.runOne.bind(siteExt); let now = 0; result.most = 0;
    siteExt.runOne = async (...a) => { result.most = Math.max(result.most, ++now); try { await sleep(700); return await real(...a); } finally { now--; } };
    const id = browser.createTab({ url: base + 'p0' }); const { wc } = browser.tabs.get(id);
    for (let i = 1; i <= 6; i++) { await sleep(250); await wc.loadURL(base + 'p' + i).catch(() => {}); }
    for (let i = 0; i < 40 && !media.list(id).items.length; i++) await sleep(250);
    result.last = media.list(id).items.map((x) => x.url.slice(base.length)); srv.close();
    result.ok = result.alone === alone && result.together === together && result.most === 1 && result.last.join() === 'p6/a.bin';
  } catch (e) { result.error = String(e && e.stack || e); }
  fs.writeFileSync(path.join(os.tmpdir(), 'novadm-selftest-siteext.json'), JSON.stringify(result, null, 2));
  app.exit(0);
};
