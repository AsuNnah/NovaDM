'use strict';
// In-app self-test: the downloads page with 1,000 entries, a few running. It must open, search and keep up with the
// progress without freezing. The limits are wide (a slow test machine passes); tools/qc.js trends tracks the numbers.
const fs = require('fs');
const os = require('os');
const path = require('path');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-biglist.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = 1024 ** 2;

module.exports = async ({ app, browser, downloads }) => {
  const result = {};
  try {
    downloads.persist = () => {};
    for (let i = 0; i < 1000; i++) {
      const running = i < 5;
      downloads.records.set(`b${i}`, { id: `b${i}`, kind: 'http', category: 'other', name: `file-${String(i).padStart(4, '0')}.zip`, sources: [`https://files.example/${i}`],
        savePath: path.join(app.getPath('userData'), `file-${i}.zip`), queue: 'main', state: running ? 'downloading' : 'done', size: 100 * MB, received: running ? i * MB : 100 * MB,
        percent: running ? i : 100, addedAt: Date.now() - i * 60000, completedAt: running ? undefined : Date.now() - i * 60000 });
    }
    const t0 = Date.now();
    const id = browser.createTab({ url: 'novadm://downloads' });
    const wc = () => browser.tabs.get(id).wc;
    const js = (code) => wc().executeJavaScript(code, true);
    let shown = 0;
    while (Date.now() - t0 < 20000 && shown < 1000) { await sleep(50); shown = await js(`typeof rows === 'undefined' ? 0 : rows.size`).catch(() => 0); }
    result.numbers = { rows: shown, openMs: Date.now() - t0 };

    // The longest time the page was busy while the progress of running downloads arrives twice a second.
    const longest = (during) => js(`(async () => { let worst = 0, last = performance.now(), on = true; const tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; if (on) setTimeout(tick, 0); }; tick(); await (${during})(); on = false; return Math.round(worst); })()`);
    const ticker = setInterval(() => { for (let i = 0; i < 5; i++) { const r = downloads.records.get(`b${i}`); r.received += MB; r.percent = Math.min(99, r.percent + 1); } downloads.emit('changed'); }, 500);
    result.numbers.updateBlockMs = await longest('() => new Promise((r) => setTimeout(r, 3000))');
    result.numbers.searchBlockMs = await longest(`async () => { const q = document.getElementById('q'); for (const v of ['f', 'fi', 'file-07', 'file-0777']) { q.value = v; q.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 200)); } }`);
    clearInterval(ticker);
    const visible = await js(`[...rows.values()].filter((r) => r.isConnected && r.checkVisibility()).length`);
    result.checks = { allListed: shown === 1000, opensInTime: result.numbers.openMs < 8000, keepsUp: result.numbers.updateBlockMs < 1000, searchKeepsUp: result.numbers.searchBlockMs < 1500, searchFindsOne: visible === 1 };
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
