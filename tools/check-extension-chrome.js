'use strict';
// TD-013: load the NovaDM browser extension in a real Google Chrome (not the stand-in API of the unit tests) and check
// that its service worker starts, hands a link to NovaDM with the key, and sends a browser download to NovaDM.
// NovaDM's side is a small stand-in for its API (/api/v1/ping, /status, /downloads) on a local port.
// Run: node tools/check-extension-chrome.js   (needs google-chrome; prints JSON, exit 0 when every check passes)
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const KEY = 'test-key-' + Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(150); } return null; };

(async () => {
  const sent = [];
  const server = http.createServer((req, res) => {
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/api/v1/ping') return json(200, { app: 'NovaDM', version: 'test' });
    if (req.url.startsWith('/api/v1/')) {
      if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { ok: false, error: 'bad key' });
      if (req.url === '/api/v1/status') return json(200, { ok: true });
      let body = '';
      req.on('data', (d) => { body += d; });
      return req.on('end', () => { sent.push(JSON.parse(body)); json(200, { ok: true, id: 'x' }); });
    }
    if (req.url === '/file.zip') { res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': 3 * 1048576, 'Content-Disposition': 'attachment; filename="file.zip"' }); return res.end(Buffer.alloc(3 * 1048576)); }
    res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<a href="/file.zip">file</a>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-chrome-'));
  const chrome = spawn(process.env.CHROME || 'google-chrome', [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    // Branded Chrome ignores --load-extension since 137; DevTools may load an unpacked extension with this switch.
    '--enable-unsafe-extension-debugging', 'about:blank',
  ], { stdio: 'ignore' });
  const result = {};
  let ws;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const devPort = await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0]);
    const version = await (await fetch(`http://127.0.0.1:${devPort}/json/version`)).json();
    result.chrome = version.Browser;
    ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let seq = 0;
    const waiting = new Map();
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
    const cdp = (method, params = {}, sessionId) => new Promise((r) => { const id = ++seq; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params, sessionId })); });

    const loaded = await cdp('Extensions.loadUnpacked', { path: path.resolve(__dirname, '..', 'browser-extension') });
    if (loaded.error) throw new Error('Chrome refused to load the extension: ' + loaded.error.message);
    const extId = loaded.result.id;
    result.extensionId = extId;
    const worker = await until(async () => (await cdp('Target.getTargets')).result.targetInfos.find((t) => t.type === 'service_worker' && t.url === `chrome-extension://${extId}/background.js`));
    result.workerStarted = !!worker;
    if (!worker) throw new Error('the extension\'s service worker did not start (was --load-extension refused?)');
    // Through the extension's own options page, as a user would: it talks to the background worker by message.
    const opt = (await cdp('Target.createTarget', { url: `chrome-extension://${extId}/options.html` })).result.targetId;
    const sessionId = (await cdp('Target.attachToTarget', { targetId: opt, flatten: true })).result.sessionId;
    const run = async (expr) => { const r = (await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId)).result; return r.exceptionDetails ? { error: r.exceptionDetails.exception?.description || r.exceptionDetails.text } : r.result.value; };
    result.libLoaded = await until(() => run("typeof NovaLib === 'object' && !!chrome.storage"), 5000);
    const send = (url) => run(`chrome.runtime.sendMessage({ type: 'send', item: { url: '${url}', referer: '${base}/' } })`);
    // Without the key it refuses, with the key it reaches NovaDM; "check" (the options page's Test button) sees the key.
    await run(`chrome.storage.local.set({ port: ${port}, key: '' })`);
    result.noKeyRefused = /Not connected/.test(((await send(`${base}/a.iso`)) || {}).error || '');
    await run(`chrome.storage.local.set({ key: '${KEY}' })`);
    result.linkSent = ((await send(`${base}/a.iso`)) || {}).ok === true && sent.some((b) => b.url === `${base}/a.iso` && b.referer === `${base}/`);
    result.check = await run("chrome.runtime.sendMessage({ type: 'check' })");

    // A download started in the browser goes to NovaDM instead (3 MB .zip: above the 1 MB default).
    const page = (await cdp('Target.createTarget', { url: `${base}/` })).result.targetId;
    const ps = (await cdp('Target.attachToTarget', { targetId: page, flatten: true })).result.sessionId;
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile, eventsEnabled: true });
    await sleep(500);
    await cdp('Runtime.evaluate', { expression: "document.querySelector('a').click()" }, ps);
    result.downloadIntercepted = !!(await until(() => sent.some((b) => b.url === `${base}/file.zip`), 15000));
    await sleep(2000); // a download Chrome kept would be on disk by now (finished or .crdownload)
    result.keptOutOfBrowser = !fs.readdirSync(profile).some((f) => /file\.zip|\.crdownload$/i.test(f));
  } catch (e) {
    result.error = e.message;
  } finally {
    try { ws && ws.close(); } catch {}
    chrome.kill();
    server.close();
    await sleep(500);
    fs.rmSync(profile, { recursive: true, force: true });
  }
  result.ok = !!(result.workerStarted && result.libLoaded && result.check && result.check.ok && result.noKeyRefused && result.linkSent && result.downloadIntercepted && result.keptOutOfBrowser);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
})();
