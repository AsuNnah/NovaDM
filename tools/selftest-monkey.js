'use strict';
// In-app self-test: a person who clicks everything at once. Random clicks, double and triple clicks, keys, drags,
// resizes and quickly opened panels on every part of the window, then a check that NovaDM still works and lost nothing.
// The seed is in the result: MONKEY_SEED=<seed> repeats a run, MONKEY_SECONDS makes it longer.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { watch, random } = require('./hostile-watch');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-monkey.json');
const KEYS = ['Tab', 'Enter', 'Escape', 'Space', 'Backspace', 'Delete', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown', 'F3', 'F5', 'F6', 'F10', 'a', 'z', '1', '/', '.', '<'];
const CHORDS = ['t', 'w', 'l', 'k', 'j', 'h', 'd', 'f', 'g', 'r', 'n', '1', '2', '9', '0', '=', '-', 'Tab'];

module.exports = async (t) => {
  const { app, browser, downloads, ipc, chromeView, overlayView, settings, getWindow } = t;
  const result = {};
  const w = watch(t);
  const seed = Number(process.env.MONKEY_SEED) || Math.floor(Math.random() * 2 ** 31);
  result.seed = seed;
  const r = random(seed);
  try {
    const body = Buffer.alloc(4 * 1024 * 1024, 7);
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/slow')) { // a download that runs while everything is clicked
        res.writeHead(200, { 'content-length': body.length, 'content-type': 'application/zip' });
        let at = 0; const tick = () => { if (res.destroyed) return; if (at >= body.length) { res.end(); return; } res.write(body.subarray(at, at + 32768)); at += 32768; setTimeout(tick, 60); }; tick();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<title>Page ${req.url}</title><style>a,button{display:block;margin:8px}</style>${Array.from({ length: 12 }, (_, i) => `<a href="/p${i}" ${i % 3 ? '' : 'target=_blank'}>link ${i}</a><button onclick="open('/w${i}')">open ${i}</button><input value="x">`).join('')}`);
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const site = `http://127.0.0.1:${server.address().port}`;
    settings.set({ downloadDir: path.join(app.getPath('userData'), 'dl'), connections: 2, skipEditor: true });
    // A record that must be neither lost nor doubled by the clicking.
    const started = downloads.add({ kind: 'http', url: `${site}/slow.zip` });
    for (let i = 0; i < 3; i++) browser.createTab({ url: `${site}/start${i}` });
    await w.sleep(1500);
    const running = downloads.records.get(started.id)?.state;

    const win = getWindow();
    const views = () => [chromeView, overlayView, ...browser.order.map((id) => browser.tabs.get(id)).filter((x) => x && x.id === browser.activeId && x.wc).map((x) => ({ webContents: x.wc, getBounds: () => ({ width: 1100, height: 650 }) }))];
    const actions = {
      click: (wc, b) => { const x = r.int(b.width); const y = r.int(b.height); const n = 1 + r.int(3); for (let i = 1; i <= n; i++) { wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: i }); wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: i }); } },
      rightClick: (wc, b) => { const at = { x: r.int(b.width), y: r.int(b.height), button: r.pick(['right', 'middle']), clickCount: 1 }; wc.sendInputEvent({ type: 'mouseDown', ...at }); wc.sendInputEvent({ type: 'mouseUp', ...at }); },
      drag: (wc, b) => { let x = r.int(b.width); let y = r.int(b.height); wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); for (let i = 0; i < 5; i++) { x = r.int(b.width); y = r.int(b.height); wc.sendInputEvent({ type: 'mouseMove', x, y, button: 'left' }); } wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); },
      key: (wc) => { for (let i = 0; i < 1 + r.int(4); i++) { const keyCode = r.pick(KEYS); wc.sendInputEvent({ type: 'keyDown', keyCode }); if (keyCode.length === 1) wc.sendInputEvent({ type: 'char', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode }); } },
      chord: (wc) => { const keyCode = r.pick(CHORDS); const modifiers = r.next() < 0.2 ? ['control', 'shift'] : ['control']; wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); },
      panel: () => { for (let i = 0; i < 4; i++) { if (r.next() < 0.6) Promise.resolve(ipc['panel.open']({ name: r.pick(['menu', 'downloads', 'history', 'media', 'tabsearch', 'shields']) })).catch(() => {}); else ipc['panel.close'](); } }, // a panel may refuse without a page
      resize: () => { win.setContentSize(420 + r.int(900), 320 + r.int(700)); },
      tab: () => { if (browser.order.length < 12) browser.createTab({ url: r.pick([`${site}/n`, 'novadm://settings', 'novadm://downloads', 'novadm://history', 'novadm://bookmarks']) }); else browser.closeTab(r.pick(browser.order)); },
    };
    const seconds = Number(process.env.MONKEY_SECONDS) || 45;
    let did = 0; let slowest = 0;
    for (const end = Date.now() + seconds * 1000; Date.now() < end; did++) {
      const v = r.pick(views());
      const name = r.pick(['click', 'click', 'click', 'click', 'rightClick', 'drag', 'key', 'key', 'chord', 'panel', 'resize', 'tab']);
      try { if (!v.webContents.isDestroyed()) actions[name](v.webContents, v.getBounds()); } catch (e) { if (!/destroyed/i.test(e.message)) w.note(`${name}: ${e.message}`); }
      await w.sleep(r.int(25));
      if (did % 100 === 99) slowest = Math.max(slowest, await w.answers());
      if (!browser.order.length) browser.createTab({ url: `${site}/again` });
    }
    // Calm again: does everything still work?
    ipc['panel.close'](); win.setContentSize(1188, 760);
    await w.sleep(1500);
    const id = browser.createTab({ url: `${site}/after` });
    let title = '';
    for (let i = 0; i < 60 && !title.includes('/after'); i++) { await w.sleep(100); const x = browser.tabs.get(id); title = (x && x.wc && x.wc.getTitle()) || ''; }
    result.did = did; result.slowestMs = slowest; result.answersMs = await w.answers(); result.trouble = w.trouble; result.known = w.known; result.closedWhileAsked = w.closed.asked; result.tabs = browser.order.length;
    const same = [...downloads.records.values()].filter((x) => (x.sources || [])[0] === `${site}/slow.zip`);
    result.slowDownload = same.map((x) => x.state);
    result.checks = { noErrors: w.trouble.length === 0, answers: result.answersMs < 2000, neverFroze: slowest < 5000, opensPages: title.includes('/after'), notDoubled: same.length <= 1, // a click on Delete may have removed it
      wasRunning: running === 'downloading' };
    server.closeAllConnections(); server.close();
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  w.finish();
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
