'use strict';
// In-app self-test (1.9.1 R01): the Download button NovaDM puts over a page's video starts a download only for a real
// click. The page's own script finds the button and calls click() and dispatches pointer events: nothing may happen.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-videobtn.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
// A playing video without a file: a canvas stream.
const PAGE = `<!doctype html><body style="margin:0"><canvas id=c width=640 height=360 style="display:none"></canvas>
<video id=v muted autoplay width=640 height=360 style="position:absolute;left:40px;top:40px"></video><script>
const g = c.getContext('2d'); let f = 0; setInterval(() => { g.fillStyle = 'hsl(' + (f++ * 9 % 360) + ',60%,50%)'; g.fillRect(0, 0, 640, 360); }, 40);
v.srcObject = c.captureStream(25);
window.findBtn = () => [...document.querySelectorAll('div')].find((d) => d.style.zIndex === '2147483647');
</script>`;

module.exports = async ({ app, browser }) => {
  const result = {};
  try {
    const server = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(PAGE); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    let requests = 0;
    browser.on('download-video-request', () => { requests++; });
    const tab = browser.activeTab();
    const loaded = new Promise((r) => tab.wc.once('did-finish-load', r));
    browser.navigate(tab.id, `http://127.0.0.1:${server.address().port}/`);
    await loaded;
    const wc = tab.wc;
    result.playing = !!(await until(() => wc.executeJavaScript('v.readyState >= 2 && !v.paused')));
    // The page's own pointer events over its video: the button must not appear.
    await wc.executeJavaScript(`for (let i = 0; i < 5; i++) document.dispatchEvent(new PointerEvent('pointermove', { clientX: 300 + i, clientY: 200, bubbles: true }));`);
    await sleep(300);
    result.shownByScript = await wc.executeJavaScript('!!(findBtn() && findBtn().style.display === "block")');
    // A real mouse move shows it.
    for (let i = 0; i < 4; i++) { wc.sendInputEvent({ type: 'mouseMove', x: 300 + i * 5, y: 200 }); await sleep(80); }
    result.shownByMouse = !!(await until(() => wc.executeJavaScript('!!(findBtn() && findBtn().style.display === "block")'), 3000));
    // The page clicks it by script, many times: nothing.
    await wc.executeJavaScript('for (let i = 0; i < 20; i++) findBtn().click(); findBtn().dispatchEvent(new MouseEvent("click", { bubbles: true }));');
    await sleep(800);
    result.afterScriptClicks = requests;
    // One real click: one request.
    const r = await wc.executeJavaScript('(() => { const b = findBtn().getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()');
    wc.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await until(() => requests > 0, 3000);
    result.afterRealClick = requests;
    server.close();
    result.ok = result.playing && !result.shownByScript && result.shownByMouse && result.afterScriptClicks === 0 && result.afterRealClick === 1;
  } catch (e) {
    result.error = String(e && e.stack || e);
  }
  fs.writeFileSync(OUT, JSON.stringify(result));
  app.exit(0);
};
