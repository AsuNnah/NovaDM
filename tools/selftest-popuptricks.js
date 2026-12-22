'use strict';
// In-app self-test: the ways pages open windows nobody asked for (without a click, late, many at once, from a frame,
// through an invisible layer, with a form), and the windows a person did ask for, which must still open. Made-up sites
// on this PC only; the clicks are real input.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-popuptricks.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// (window.open: inside onclick, a plain open() is document.open.)
// name: [what the page holds (OTHER is another site), windows that must open (or 'question'), click with Ctrl]. #x is clicked when present.
const CASES = {
  'without a click': ['<script>window.open("OTHER/a"); setTimeout(() => window.open("OTHER/b"), 300)</script>', 0],
  'long after a click': ['<button id="x" onclick="setTimeout(() => window.open(`OTHER/a`), 1500)">x</button>', 0],
  'ten from one click': ['<button id="x" onclick="for (let i = 0; i < 10; i++) window.open(`OTHER/${i}`)">x</button>', 0],
  'from a frame': ['<iframe src="OTHER/frame" width="300" height="100"></iframe>', 0],
  'an invisible layer over the page': ['<button id="x">Play</button><a href="OTHER/ad" target="_blank" style="position:fixed;inset:0;opacity:0;z-index:9"></a>', 0],
  'a form sent by a script': ['<form id="f" action="OTHER/a" target="_blank"></form><script>setTimeout(() => f.submit(), 200)</script>', 0],
  'a click made by a script': ['<a id="l" href="OTHER/a" target="_blank">x</a><script>setTimeout(() => l.click(), 200)</script>', 0],
  'on every key and move': ['<button id="x">x</button><script>for (const k of ["mousemove", "mousedown", "keydown"]) addEventListener(k, () => window.open("OTHER/" + k))</script>', 0],
  'asked for: a link of the same site': ['<a id="x" href="/a" target="_blank">x</a>', 1],
  'asked for: Ctrl and a link to another site': ['<a id="x" href="OTHER/a">x</a>', 1, true],
  // Opened by the page's own script, so NovaDM asks first (popup.js): the question must come.
  'asked for: a button': ['<button id="x" onclick="window.open(`/a`)">x</button>', 'question'],
  'asked for: a form': ['<form action="/a" target="_blank"><button id="x">x</button></form>', 'question'],
};

module.exports = async ({ app, browser }) => {
  const result = { cases: {} };
  try {
    const names = Object.keys(CASES);
    const server = http.createServer((req, res) => {
      const other = `http://localhost:${server.address().port}`; // another site than 127.0.0.1
      const m = /^\/case(\d+)/.exec(req.url);
      res.writeHead(200, { 'content-type': 'text/html' });
      const body = m ? CASES[names[m[1]]][0] : req.url === '/frame' ? '<script>setInterval(() => window.open("OTHER/f"), 200)</script>' : 'opened';
      res.end(`<!doctype html><title>${m ? names[m[1]] : 'opened'}</title><style>#x{position:fixed;left:40px;top:40px;width:200px;height:60px}</style>${body.replaceAll('OTHER', other)}`);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const site = `http://127.0.0.1:${server.address().port}`;
    const wrong = [];
    let asked = 0;
    browser.on('popup-ask', () => { asked++; });
    for (const [i, name] of names.entries()) {
      const [, want, ctrl] = CASES[name];
      const before = new Set(browser.order); asked = 0; // from the first moment: some open at once
      const id = browser.createTab({ url: `${site}/case${i}` });
      before.add(id);
      const wc = browser.tabs.get(id).wc;
      for (let k = 0; k < 60 && wc.getTitle() !== name; k++) await sleep(50);
      await sleep(300);
      if (await wc.executeJavaScript('Boolean(document.getElementById("x"))')) {
        const at = { x: 100, y: 70, ...(ctrl ? { modifiers: ['control'] } : {}) };
        wc.sendInputEvent({ type: 'mouseMove', ...at });
        wc.sendInputEvent({ type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', ...at, button: 'left', clickCount: 1 });
        if (!want) for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'a' });
      }
      await sleep(want ? 1200 : 2600);
      const opened = browser.order.filter((x) => !before.has(x));
      result.cases[name] = { opened: opened.length, asked };
      if (want === 'question' ? opened.length || !asked : opened.length !== want) wrong.push(`${name}: ${opened.length} opened, ${asked} questions, expected ${want}`);
      for (const x of [...opened, id]) if (browser.tabs.has(x)) browser.closeTab(x);
      await sleep(150);
    }
    result.wrong = wrong;
    result.checks = { allRight: wrong.length === 0 };
    server.closeAllConnections(); server.close();
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
