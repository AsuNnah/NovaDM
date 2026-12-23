'use strict';
// In-app self-test (REQ-317, 1.10.6, #156-#160): the accessibility audit (ui-audit.js) finds nothing on the toolbar with its badges,
// the menu, the tab search, and the pages that were too wide at 200 % zoom. Pictures at 200 % go to the temp folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { audit } = require('./ui-audit');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-access.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(50); } return null; };

module.exports = async ({ app, browser, browsing, downloads, chromeView, overlayView, getWindow }) => {
  const result = { problems: [] };
  try {
    getWindow().setContentSize(1188, 760);
    const bar = (js) => chromeView.webContents.executeJavaScript(js);
    const look = async (name, wc, o) => result.problems.push(...(await audit(wc, o)).map((p) => `${name}: ${p.rule} ${p.where} ${p.message}`));
    await until(() => bar("typeof setBadge === 'function'"));
    await bar("setBadge('dl-badge', 3); setBadge('media-badge', 120, ' found'); for (const b of ['reader-btn', 'star-btn']) $(b).classList.remove('hidden'); 1");
    result.names = await bar("[$('dl-btn'), $('media-btn')].map((b) => b.getAttribute('aria-label'))");
    await look('toolbar', chromeView.webContents);
    await bar("setBadge('dl-badge', 0); 1");
    result.plain = await bar("$('dl-btn').getAttribute('aria-label')");
    for (const [name, open] of [['tab search', "call('panel.open', { name: 'tabsearch' })"], ['menu', "$('menu-btn').click()"]]) {
      await bar(`${open}; 1`);
      result[name] = await until(() => overlayView.webContents.executeJavaScript("!document.getElementById('pop').hidden"));
      // Not halfway its fade: the colours would be measured against what shines through.
      await overlayView.webContents.executeJavaScript('Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))).then(() => 1)');
      await look(name, overlayView.webContents);
      await bar("call('panel.close', {}).catch(() => {}); 1"); await sleep(300);
    }
    for (let i = 0; i < 4; i++) browsing.bookmarks.add({ title: `A bookmark with a long name ${i}`, url: `https://site${i}.example/a/long/path` });
    for (let i = 0; i < 3; i++) downloads.records.set(`t${i}`, { id: `t${i}`, kind: 'http', state: ['paused', 'error', 'completed'][i], name: `a-file-with-a-rather-long-name-${i}.zip`, savePath: path.join(os.tmpdir(), `x${i}.zip`), sources: ['https://files.example/x.zip'], category: 'archives', size: 7e8, received: 3e8, addedAt: Date.now(), createdAt: Date.now() });
    for (const page of ['newtab', 'bookmarks', 'downloads', 'downloads/queues', 'history']) {
      const tab = browser.tabs.get(browser.openInternal(page));
      await until(() => !tab.wc.isLoading() && tab.wc.getURL().includes(page)); await sleep(600);
      await look(page, tab.wc, { zoom: true });
      tab.wc.setZoomFactor(2); await sleep(300);
      fs.writeFileSync(path.join(os.tmpdir(), `novadm-access-${page.replace('/', '-')}.png`), (await tab.wc.capturePage()).toPNG());
      // The page itself can hide what doesn't fit, which the audit doesn't see: the names in the list must have room.
      if (page === 'downloads') result.nameWidth = await tab.wc.executeJavaScript("Math.min(...[...document.querySelectorAll('.r .nm')].map((e) => e.clientWidth))");
      if (page === 'newtab') { result.rows = await tab.wc.executeJavaScript("(() => { const r = [...document.querySelectorAll('.nr')]; return { n: r.length, inside: r.every((x) => x.querySelector('button').getBoundingClientRect().bottom <= x.getBoundingClientRect().bottom + 1) }; })()"); }
      tab.wc.setZoomFactor(1);
    }
    result.ok = !result.problems.length && result.menu && result['tab search'] && result.names[0] === 'Downloads, 3' && result.names[1] === 'Videos on this page, 99+ found' && result.plain === 'Downloads' && result.rows.n > 0 && result.rows.inside && result.nameWidth > 100 && result.nameWidth < 1000;
  } catch (err) { result.error = String((err && err.stack) || err); }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(result.ok ? 0 : 1);
};
