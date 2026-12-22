'use strict';
// In-app self-test: 200 downloads at once, some with the same name, a few that fail, while the list is paused and
// resumed. Never more running than allowed, every file right, nothing lost, doubled or overwritten.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-queue200.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const COUNT = 200;
const bodyOf = (i) => crypto.createHash('sha512').update(`file ${i}`).digest().toString('hex').repeat(40); // about 5 KB, different for each

module.exports = async ({ app, downloads, settings }) => {
  const result = {};
  try {
    const server = http.createServer((req, res) => {
      const i = Number(/\/(\d+)\//.exec(req.url)[1]);
      if (i % 40 === 39) { res.writeHead(404); res.end(); return; }
      const b = Buffer.from(bodyOf(i));
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      const a = m ? Number(m[1]) : 0; const e = m && m[2] ? Math.min(Number(m[2]), b.length - 1) : b.length - 1;
      setTimeout(() => { res.writeHead(m ? 206 : 200, { 'content-type': 'application/zip', 'content-length': e - a + 1, 'accept-ranges': 'bytes', ...(m ? { 'content-range': `bytes ${a}-${e}/${b.length}` } : {}) }); res.end(b.subarray(a, e + 1)); }, 20 + (i % 5) * 20);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const site = `http://127.0.0.1:${server.address().port}`;
    const dir = path.join(app.getPath('userData'), 'q200');
    settings.set({ downloadDir: dir, maxActive: 3, connections: 2, categoryFolders: false, notifyOnComplete: false });
    const ids = [];
    for (let i = 0; i < COUNT; i++) ids.push(downloads.add({ kind: 'http', url: `${site}/${i}/${i % 10 ? `file-${i}` : 'same-name'}.zip` }).id);
    const get = () => ids.map((id) => downloads.records.get(id)).filter(Boolean);
    let most = 0; let paused = false;
    for (const end = Date.now() + 200000; Date.now() < end; await sleep(20)) {
      const now = get();
      most = Math.max(most, now.filter((r) => ['downloading', 'connecting'].includes(r.state)).length);
      const over = now.filter((r) => ['done', 'error'].includes(r.state)).length;
      if (!paused && over > 60) { paused = true; for (const r of now.filter((x) => ['downloading', 'queued'].includes(x.state)).slice(0, 40)) downloads.pause(r.id); await sleep(300); for (const r of get().filter((x) => x.state === 'paused')) downloads.resume(r.id); }
      if (over === COUNT) break;
    }
    const all = get();
    const wrong = []; const paths = new Set();
    all.forEach((r, i) => {
      if (i % 40 === 39) { if (r.state !== 'error') wrong.push(`${i}: a missing file ended as ${r.state}`); return; }
      if (r.state !== 'done') { wrong.push(`${i}: ${r.state} ${r.error || ''}`); return; }
      if (paths.has(r.savePath)) wrong.push(`${i}: two downloads have the path ${path.basename(r.savePath)}`);
      paths.add(r.savePath);
      if (!fs.existsSync(r.savePath) || fs.readFileSync(r.savePath, 'utf8') !== bodyOf(i)) wrong.push(`${i}: ${path.basename(r.savePath)} has the wrong content`);
    });
    const left = fs.readdirSync(dir).filter((f) => /\.(part|meta|tmp)$/.test(f));
    result.most = most; result.wrong = wrong.slice(0, 15); result.leftovers = left.slice(0, 10); result.states = all.reduce((c, r) => ({ ...c, [r.state]: (c[r.state] || 0) + 1 }), {});
    result.checks = { allThere: all.length === COUNT, allRight: wrong.length === 0, neverTooMany: most <= 3, wasPaused: paused, nothingLeft: left.length === 0 };
    server.closeAllConnections(); server.close();
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
