'use strict';
// In-app self-test (1.11.0): a click on Download in the Videos panel shows that it worked: the button says "Added" for
// about two seconds (a second click does nothing meanwhile), then "Download" again. A made-up local page and video.
const os = require('os');
const path = require('path');
const http = require('http');
const { finish } = require('./in-app');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-addedfeedback.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
const VIDEO = Buffer.alloc(600 * 1024, 1);

module.exports = async ({ app, browser, chromeView, overlayView, ipc }) => {
  const result = { checks: {} };
  const c = result.checks;
  let server;
  try {
    let asked = 0;
    server = http.createServer((req, res) => {
      if (req.url.startsWith('/v.mp4')) { asked++; res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO.length }); return res.end(VIDEO); }
      res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>V</title><video src="/v.mp4" autoplay muted></video>');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const id = browser.createTab({ url: `http://127.0.0.1:${server.address().port}/` });
    browser.selectTab(id);
    c.found = !!(await until(async () => ipc['media.state'] ? (ipc['media.state']().items || []).length : asked > 0, 15000));
    await sleep(1000);
    const p = overlayView.webContents;
    await chromeView.webContents.executeJavaScript("document.getElementById('media-btn').click()");
    const btn = "[...content.querySelectorAll('.vid .btn')].find((b) => /Download|Added/.test(b.textContent))";
    c.panelOpen = !!(await until(() => p.executeJavaScript(`current === 'media' && !!(${btn})`)));
    result.before = await p.executeJavaScript(`(${btn}).textContent`);
    await p.executeJavaScript(`(${btn}).click()`);
    result.after = await until(() => p.executeJavaScript(`(() => { const b = ${btn}; return b && b.classList.contains('done') ? b.textContent : ''; })()`), 4000);
    await sleep(2600);
    result.later = await p.executeJavaScript(`(${btn}).textContent`);
    c.saysAdded = result.before === 'Download' && result.after === 'Added';
    c.backAfterAMoment = result.later === 'Download';
  } catch (e) { result.fatal = String(e && e.stack || e); }
  finish(app, OUT, result, { checks: c, server });
};
