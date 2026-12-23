'use strict';
// In-app self-test (1.10.8): what a redirected download tells the next server about the page, on every path a request can take.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('../src/main/net');
const { Transport } = require('../src/main/transport');

module.exports = async ({ app, browser }) => {
  const result = {};
  const seen = {}; // address -> the Referer it came with
  const servers = [0, 1].map(() => http.createServer((q, res) => {
    seen[q.url] = q.headers.referer || '';
    const to = new URL(q.url, 'http://x').searchParams.get('to');
    if (to) { res.writeHead(302, { Location: to }); return res.end(); }
    res.writeHead(200); res.end('ok');
  }));
  try {
    for (const s of servers) await new Promise((r) => s.listen(0, '127.0.0.1', r));
    // Two sites: 127.0.0.1 and localhost.
    const here = `http://127.0.0.1:${servers[0].address().port}`; const there = `http://localhost:${servers[1].address().port}`;
    const page = `${here}/page?private=1`; const session = browser.normalSession;
    const go = async (name, open) => {
      for (const [where, base] of [['same', here], ['other', there]]) {
        const end = `${base}/end-${name}-${where}`;
        const c = await open(`${here}/start-${name}-${where}?to=${encodeURIComponent(end)}`); if (c.abort) c.abort();
        result[`${name} ${where}`] = seen[new URL(end).pathname];
      }
    };
    const headers = { referer: page };
    await go('plain', (u) => net.open(u, { session, headers }));
    await go('guarded', (u) => net.open(u, { session, headers, guard: () => {} }));
    const t = new Transport({ session }); await go('direct', (u) => t.directOpen(u, { session, headers }));
    const want = { same: page, other: `${here}/` };
    result.ok = ['plain', 'guarded', 'direct'].every((n) => ['same', 'other'].every((w) => result[`${n} ${w}`] === want[w]));
  } catch (e) { result.fatal = String((e && e.stack) || e); }
  for (const s of servers) s.close();
  fs.writeFileSync(path.join(os.tmpdir(), 'novadm-selftest-referer.json'), JSON.stringify(result, null, 2));
  app.exit(0);
};
