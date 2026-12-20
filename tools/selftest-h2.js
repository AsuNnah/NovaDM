'use strict';
// In-app self-test for 1.10.3: downloads from an HTTP/2 server through the real network stacks.
// The server limits each connection; NovaDM's extra ones are its own and use HTTP/1.1 (HTTP/2 is slow on far servers).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http2 = require('http2');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-h2.json');
const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async ({ app, browser, downloads, settings }) => {
  const result = { checks: {} };
  try {
    const tls = process.env.NOVADM_TLS_DIR;
    if (!tls) throw new Error('set NOVADM_TLS_DIR (key.pem, cert.pem)');
    const cert = fs.readFileSync(path.join(tls, 'cert.pem'));
    const body = crypto.randomBytes(48 * MB);
    const rate = 2 * MB; const free = new Map(); const seen = {};
    const turn = (key, n) => { const at = Math.max(Date.now(), free.get(key) || 0) + (n / rate) * 1000; free.set(key, at); return sleep(at - Date.now()); };
    const server = http2.createSecureServer({ key: fs.readFileSync(path.join(tls, 'key.pem')), cert, allowHTTP1: true }, async (req, res) => {
      seen[req.httpVersion] = (seen[req.httpVersion] || 0) + 1;
      const socket = req.httpVersion === '2.0' ? req.stream.session : req.socket; let open = true; res.on('close', () => { open = false; });
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || 'bytes=0-'); const to = m[2] ? Number(m[2]) : body.length - 1;
      res.writeHead(206, { 'Content-Range': `bytes ${m[1]}-${to}/${body.length}`, 'Content-Length': to - m[1] + 1, ETag: '"h"' });
      for (let p = Number(m[1]); p <= to && open; p += 32768) { const part = body.subarray(p, Math.min(to + 1, p + 32768)); await turn(socket, part.length); if (open) res.write(part); }
      res.end();
    });
    server.on('sessionError', () => {});
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const fp = 'sha256/' + crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('base64');
    browser.normalSession.setCertificateVerifyProc((_r, cb) => cb(0)); // test certificate, for both stacks
    downloads.transport.certFor = () => [fp];
    settings.set({ downloadDir: path.join(app.getPath('userData'), 'dl-h2'), categoryFolders: false, connections: 8, downloadTransport: 'auto' });
    const t0 = Date.now(); let rec;
    const { id } = downloads.add({ kind: 'http', url: `https://localhost:${server.address().port}/f.bin`, name: 'f.bin' });
    do { await sleep(100); rec = downloads.get(id); } while (!['done', 'error'].includes(rec.state) && Date.now() - t0 < 60000);
    Object.assign(result, { state: rec.state, error: rec.error, seconds: (Date.now() - t0) / 1000, requests: seen });
    result.checks.same = rec.state === 'done' && fs.readFileSync(rec.savePath).equals(body);
    result.checks.ownConnections = seen['2.0'] === 1 && seen['1.1'] >= 7; // the browser's first one, then our own
    result.checks.fast = result.seconds < 12; // one shared connection: 24 s
    server.close();
  } catch (e) { result.error = String((e && e.stack) || e); }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.quit();
};
