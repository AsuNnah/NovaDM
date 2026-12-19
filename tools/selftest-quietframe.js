'use strict';
// In-app self-test for 1.10.0: the Downloads page while a file downloads: a speed limit can be typed in full, the details
// follow the last change, and a button isn't swapped out between press and release.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const OUT = path.join(os.tmpdir(), 'novadm-selftest-quietframe.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async ({ app, browser, downloads, settings }) => {
  const c = {}; const result = { checks: c };
  try {
    const size = 60 * 1024 * 1024;
    const server = http.createServer((req, res) => {
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || ''); let off = m ? Number(m[1]) : 0; const end = m && m[2] ? Number(m[2]) : size - 1;
      res.writeHead(m ? 206 : 200, { 'content-length': end - off + 1, 'accept-ranges': 'bytes', ...(m ? { 'content-range': `bytes ${off}-${end}/${size}` } : {}) });
      const tick = () => { if (res.destroyed) return; const n = Math.min(32768, end - off + 1); if (n <= 0) return res.end(); res.write(Buffer.alloc(n)); off += n; setTimeout(tick, 40); };
      tick();
    });
    const base = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
    settings.set({ downloadDir: path.join(app.getPath('userData'), 'dl'), connections: 1 });
    downloads.add({ kind: 'http', url: `${base}/slow.zip` });
    const tab = browser.tabs.get(browser.openInternal('downloads')); await sleep(2000);
    const run = (code) => tab.wc.executeJavaScript(code);
    const d = downloads.list()[0];
    await run(`openDetails('${d.id}')`); await sleep(300);
    await run("document.querySelector('#det [data-k=limit]').click()"); await sleep(400);
    await run("(() => { const s = document.querySelector('#det select'); s.value = 'own'; s.dispatchEvent(new Event('change')); })()");
    for (const v of ['5', '50', '500']) { await run(`(() => { const i = document.querySelector('#det input'); if (i) { i.value = '${v}'; i.dispatchEvent(new Event('input')); } })()`); await sleep(400); }
    c.notSavedWhileTyping = !downloads.get(d.id).speedLimitKBps;
    c.stillTyping = await run("document.querySelector('#det input') === document.activeElement");
    await run("document.querySelector('#det input').dispatchEvent(new Event('change'))"); await sleep(500);
    c.limitSaved = downloads.get(d.id).speedLimitKBps === 500;

    // Pressed: the filter under the pointer stays the same button while the list changes, and is drawn again after.
    await run("window.b = document.querySelector('#nav .si'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); await sleep(1200);
    c.heldWhilePressed = await run('b.isConnected');
    await run("document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))"); await sleep(1200);
    c.drawnAfter = !(await run('b.isConnected'));

    downloads.pause(d.id); await sleep(1800);
    result.details = await run("document.getElementById('det').innerText");
    c.detailsSayPaused = /Paused/.test(result.details) && /Resume/.test(result.details);
    await downloads.cancel(d.id, true);
    server.close();
    result.ok = Object.values(c).every(Boolean);
  } catch (e) { result.error = String((e && e.stack) || e); }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
