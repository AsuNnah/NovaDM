'use strict';
// In-app self-test (1.11.0): picture-in-picture opens the tab's playing video in Chromium's own window, also inside an
// embedded player (frame); asked again it closes; a site that turns it off, or a page without video, says so. Local pages.
const os = require('os');
const path = require('path');
const http = require('http');
const { finish } = require('./in-app');
const { togglePictureInPicture } = require('../src/main/pip');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-pip.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
// A playing video without a file: a canvas that keeps drawing, as a stream.
const VIDEO = (attrs = '') => `<canvas id="c" width="160" height="90"></canvas><video id="v" muted autoplay ${attrs}></video><script>
  const c = document.getElementById('c'), x = c.getContext('2d'); let n = 0;
  setInterval(() => { x.fillStyle = n++ % 2 ? '#c33' : '#33c'; x.fillRect(0, 0, 160, 90); }, 50);
  const v = document.getElementById('v'); v.srcObject = c.captureStream(20); v.play();
</script>`;
const PAGES = {
  '/video': VIDEO(),
  '/off': VIDEO('disablePictureInPicture'),
  '/framed': '<p>An embedded player:</p><iframe src="/video" width="400" height="300"></iframe>',
  '/none': '<p>No video here.</p>',
};

module.exports = async ({ app, browser, ipc }) => {
  const result = { checks: {} };
  const c = result.checks;
  let server;
  try {
    server = http.createServer((req, res) => { const p = PAGES[req.url]; res.writeHead(p ? 200 : 404, { 'content-type': 'text/html' }); res.end(p || ''); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const open = async (p) => {
      const id = browser.createTab({ url: base + p });
      const wc = browser.tabs.get(id).wc;
      await until(() => !wc.isLoading() && wc.getURL().endsWith(p));
      await until(() => wc.mainFrame.framesInSubtree.some((f) => f.executeJavaScript("!!document.querySelector('video') && document.querySelector('video').videoWidth > 0").catch(() => false)), 3000);
      await sleep(500);
      return wc;
    };
    const inPip = (wc) => Promise.all(wc.mainFrame.framesInSubtree.map((f) => f.executeJavaScript('!!document.pictureInPictureElement').catch(() => false))).then((a) => a.some(Boolean));

    let wc = await open('/video');
    result.video = await togglePictureInPicture(wc);
    result.videoShown = await inPip(wc);
    result.again = await togglePictureInPicture(wc);
    result.againShown = await inPip(wc);
    c.opens = result.video === 'open' && result.videoShown;
    c.closesWhenAskedAgain = result.again === 'closed' && !result.againShown;

    // The video panel's button: the active tab's video.
    browser.selectTab([...browser.tabs.values()].find((t) => t.wc === wc).id);
    result.panel = await ipc['media.pip']();
    c.panelButton = result.panel === 'open' && await inPip(wc);
    await ipc['media.pip']();

    wc = await open('/framed');
    result.framed = await togglePictureInPicture(wc);
    c.embeddedPlayer = result.framed === 'open' && await inPip(wc);
    await togglePictureInPicture(wc);

    result.off = await togglePictureInPicture(await open('/off'));
    c.siteTurnedOff = result.off === 'refused';
    result.none = await togglePictureInPicture(await open('/none'));
    c.noVideo = result.none === 'none';
  } catch (e) { result.fatal = String(e && e.stack || e); }
  finish(app, OUT, result, { checks: c, server });
};
