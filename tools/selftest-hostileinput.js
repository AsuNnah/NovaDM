'use strict';
// In-app self-test: injection code and strange text in every field of NovaDM's own pages, and in everything a website
// names (titles, bookmarks, history, downloads). Nothing of it may run, become part of the page, or break the page.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { watch } = require('./hostile-watch');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-hostileinput.json');
const BAD = [
  '<img src=x onerror="window.__ran=1"><svg onload="window.__ran=2">', '"><script>window.__ran=3</script>', '\' autofocus onfocus=window.__ran=4 x=\'', 'javascript:window.__ran=5',
  '`${window.__ran=6}`', '{{constructor.constructor("window.__ran=7")()}}', '../../../etc/passwd', '..\\..\\CON', 'a\u202egpj.exe', '\u200b\u200b', '-1', '1e999', 'null', '__proto__', '%00%0d%0a', "'; DROP TABLE x;--", '$(touch x)', '😀'.repeat(200), 'A'.repeat(100000),
];
const PAGES = ['newtab', 'downloads', 'downloads/queues', 'history', 'bookmarks', 'settings', 'settings/privacy', 'settings/downloads', 'settings/add-ons', 'settings/about'];

module.exports = async (t) => {
  const { app, browser, browsing, downloads, ipc, chromeView, overlayView, settings } = t;
  const result = {};
  const w = watch(t);
  try {
    const mark = BAD.slice(0, 6).join(' ');
    // What websites name.
    downloads.persist = () => {};
    downloads.records.set('h', { id: 'h', kind: 'http', category: 'other', name: `${mark}.zip`, error: mark, sources: [`https://x.example/${mark}`], savePath: path.join(app.getPath('userData'), 'h.zip'), queue: 'main', state: 'error', size: 1, received: 0, percent: 0, addedAt: Date.now(), pageUrl: `https://x.example/?${mark}` });
    browsing.bookmarks.add({ title: mark, folder: true, parent: 'bar' });
    browsing.bookmarks.add({ title: mark, url: `https://x.example/?q=${mark}`, parent: 'bar' });
    browsing.history.add({ url: `https://x.example/${encodeURIComponent(mark)}`, title: mark });
    const keep = settings.all ? { ...settings.all() } : null;

    // In every view: did code run, or did a planted element become part of the page?
    const hurt = (wc) => wc.executeJavaScript(`window.__ran !== undefined ? 'code ran: ' + window.__ran : document.querySelector('img[src="x"], svg[onload], [onfocus]') ? 'planted element in the page' : ''`, true);
    const problems = [];
    const look = async (where) => {
      for (const [n, v] of [['toolbar', chromeView], ['panel', overlayView]]) { const p = await hurt(v.webContents); if (p) problems.push(`${where}, ${n}: ${p}`); }
    };
    let fields = 0;
    const attack = (wc) => wc.executeJavaScript(`(async () => {
      const bad = ${JSON.stringify(BAD)}; let n = 0;
      const set = (e, v) => { const d = Object.getOwnPropertyDescriptor(e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value'); d.set.call(e, v); for (const k of ['input', 'change']) e.dispatchEvent(new Event(k, { bubbles: true })); };
      for (const e of [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button]), textarea')]) {
        n++;
        for (const v of bad) { if (!e.isConnected) break; set(e, v); }
        e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        e.dispatchEvent(new FocusEvent('blur'));
        await new Promise((r) => setTimeout(r, 15));
      }
      return n;
    })()`, true);

    for (const p of PAGES) {
      const id = browser.createTab({ url: `novadm://${p}` });
      await w.sleep(900);
      const wc = () => browser.tabs.get(id) && browser.tabs.get(id).wc;
      if (!wc()) { problems.push(`${p}: its tab is gone`); continue; }
      const n = await Promise.race([attack(wc()), w.sleep(25000).then(() => -1)]);
      if (n < 0) problems.push(`${p}: a field hung the page`); else fields += n;
      await w.sleep(300);
      const h = wc() && await Promise.race([hurt(wc()), w.sleep(5000).then(() => 'does not answer')]);
      if (h) problems.push(`${p}: ${h}`);
      await look(p);
      browser.closeTab(id);
    }
    // The address bar and the panels.
    for (const name of ['menu', 'downloads', 'history', 'media', 'grabber', 'shields', 'tabsearch']) {
      await Promise.resolve(ipc['panel.open']({ name })).catch(() => {}); // some panels need a page
      await w.sleep(300);
      fields += Math.max(0, await Promise.race([attack(overlayView.webContents), w.sleep(15000).then(() => -1)]));
      await look(`panel ${name}`);
      ipc['panel.close']();
    }
    fields += await attack(chromeView.webContents);
    await w.sleep(800);
    await look('address bar');

    result.fields = fields; result.problems = problems; result.trouble = w.trouble; result.known = w.known; result.answersMs = await w.answers();
    result.opened = w.opened.slice(0, 10);
    // The settings page wrote what it was given: they must still be values of the right kind.
    const now = settings.all ? settings.all() : {};
    result.settingsOfAnotherKind = keep ? Object.keys(keep).filter((k) => keep[k] !== null && now[k] !== null && now[k] !== undefined && typeof now[k] !== typeof keep[k]) : [];
    result.checks = { fieldsFound: fields > 20, nothingRan: problems.length === 0, noErrors: w.trouble.length === 0, stillAnswers: result.answersMs < 2000, settingsKeepTheirKind: result.settingsOfAnotherKind.length === 0,
      nothingOpened: !w.opened.some((x) => /^(javascript|data|file):|passwd|\.exe$/i.test(x)) };
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  w.finish();
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
