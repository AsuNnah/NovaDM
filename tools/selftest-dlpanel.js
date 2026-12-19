'use strict';
// In-app self-test (AU-27): the toolbar Downloads panel keeps showing progress, but doesn't redraw under a link being
// typed; once the field is empty again the progress catches up.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = path.join(os.tmpdir(), 'novadm-selftest-dlpanel.json');

module.exports = async ({ app, downloads, settings, ipc, overlayView }) => {
  const result = {};
  try {
    const body = Buffer.alloc(8 * 1024 * 1024, 1);
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Length': body.length, 'Content-Type': 'application/zip' });
      let off = 0; const tick = () => { if (res.destroyed || off >= body.length) return res.end(); res.write(body.subarray(off, off + 32 * 1024)); off += 32 * 1024; setTimeout(tick, 40); };
      tick();
    });
    const base = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
    settings.set({ downloadDir: path.join(app.getPath('userData'), 'dl-panel'), connections: 1 });
    downloads.add({ kind: 'http', url: base + '/slow.zip' });
    await sleep(1500);
    ipc['panel.open']({ name: 'downloads' });
    await sleep(1500);
    const wc = overlayView.webContents;
    const tags = () => wc.executeJavaScript(`[...document.querySelectorAll('.dp .note-line')].map((t) => t.textContent).join(' | ')`);
    const a = await tags(); await sleep(1200); const b = await tags();
    result.progressMoves = !!a && a !== b;
    await wc.executeJavaScript(`(() => { const i = document.querySelector('[data-k=paste]'); i.focus(); i.value = 'https://example.com/fi'; })()`);
    const c = await tags(); await sleep(1500); const d = await tags();
    result.typedKept = (await wc.executeJavaScript(`document.querySelector('[data-k=paste]') && document.querySelector('[data-k=paste]').value`)) === 'https://example.com/fi';
    result.heldWhileTyping = c === d;
    await wc.executeJavaScript(`(() => { const i = document.querySelector('[data-k=paste]'); i.value = ''; i.blur(); })()`);
    await sleep(800);
    result.catchesUp = (await tags()) !== d;
    // Closed by a click outside: the press starts in the panel, the release lands elsewhere. Reopened, it must update.
    await wc.executeJavaScript(`document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
    ipc['panel.close']();
    await sleep(300);
    ipc['panel.open']({ name: 'downloads' });
    await sleep(800);
    const e = await tags(); await sleep(1200);
    result.updatesAfterReopen = (await tags()) !== e;
    result.ok = result.progressMoves && result.typedKept && result.heldWhileTyping && result.catchesUp && result.updatesAfterReopen;
    server.close();
  } catch (e) {
    result.error = String(e && e.stack || e);
  }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
