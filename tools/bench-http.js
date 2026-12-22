'use strict';
// Download-engine bench: NovaDM's HttpDownload against a local server with the network trouble of Mister Download
// Manager's published benchmark (docs/bench/run5 in that project): per-connection caps, latency, one slow
// connection in three, a 2-connection server, dropped connections, a small file. Loopback, so it times the engine.
// node tools/bench-http.js [runs=5] [scenario,...]   -> median ms per scenario, connections and requests.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { HttpDownload } = require('../src/main/download/http');

const MB = 1024 * 1024;
const SCENARIOS = {
  'fast-256m': { size: 256 * MB },
  'capped-100m': { size: 100 * MB, rate: 2 * MB },
  'latency-100m': { size: 100 * MB, rate: 4 * MB, latency: 150 },
  'slowconn-32m': { size: 32 * MB, rate: 2 * MB, slowEvery: 3, slowRate: 128 * 1024 },
  'maxconns-50m': { size: 50 * MB, rate: 2 * MB, maxConns: 2 },
  'drops-50m': { size: 50 * MB, rate: 4 * MB, dropEvery: 2, dropAfter: 2 * MB },
  'shared-64m': { size: 64 * MB, totalRate: 16 * MB, latency: 100 }, // one line shared by all connections (a normal internet link)
  'small-256k': { size: 256 * 1024 },
};

const bodies = new Map();
function body(size) {
  if (!bodies.has(size)) bodies.set(size, crypto.randomBytes(size)); // random: a part written at the wrong place shows
  return bodies.get(size);
}

function server(sc) {
  const data = body(sc.size);
  const st = { conns: 0, requests: 0, active: 0, sending: 0 };
  const srv = http.createServer((req, res) => {
    st.requests++;
    const n = st.requests;
    if (sc.maxConns && st.active >= sc.maxConns) { res.writeHead(503, { 'Retry-After': '1' }); return res.end(); }
    st.active++;
    res.on('close', () => { st.active--; });
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
    const head = { 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ETag: '"b"', 'Content-Type': 'application/octet-stream' };
    if (m) head['Content-Range'] = `bytes ${start}-${end}/${data.length}`;
    const slice = data.subarray(start, end + 1);
    const fixed = sc.slowEvery && n % sc.slowEvery === 0 ? sc.slowRate : sc.rate;
    const drop = sc.dropEvery && n % sc.dropEvery === 0 ? sc.dropAfter : Infinity;
    setTimeout(() => {
      res.writeHead(m ? 206 : 200, head);
      st.sending++; res.on('close', () => { st.sending--; }); // only connections sending share the line
      if (!fixed && !sc.totalRate && drop === Infinity) return res.end(slice);
      const chunk = 64 * 1024;
      let at = 0;
      const step = () => {
        if (res.destroyed) return;
        if (at >= drop) return res.destroy();
        if (at >= slice.length) return res.end();
        const piece = slice.subarray(at, at + chunk);
        at += piece.length;
        const ok = res.write(piece);
        const rate = sc.totalRate ? sc.totalRate / Math.max(1, st.sending) : fixed;
        const wait = rate ? (piece.length / rate) * 1000 : 0;
        if (ok || wait) setTimeout(step, wait); else res.once('drain', step);
      };
      step();
    }, sc.latency || 0);
  });
  srv.on('connection', () => { st.conns++; });
  return { srv, st };
}

let received = 0; // at the client's sockets: what a server hands to its socket includes what the client never reads
function nodeOpen(url, { headers = {}, range, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (range) h.range = range;
    const req = http.get(url, { headers: h, agent: false }, (res) => resolve({ req, res, finalUrl: url, status: res.statusCode, headers: res.headers, abort: () => req.destroy() }));
    req.on('error', reject);
    req.on('close', () => { if (req.socket) received += req.socket.bytesRead; });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
  });
}

async function once(name, connections) {
  const sc = SCENARIOS[name];
  const { srv, st } = server(sc);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-bench-'));
  const savePath = path.join(dir, 'f.bin');
  const dl = new HttpDownload({ id: 'b', url: `http://127.0.0.1:${srv.address().port}/f.bin`, savePath, connections, openConn: nodeOpen });
  received = 0;
  const t0 = process.hrtime.bigint();
  await new Promise((res, rej) => { dl.on('done', res); dl.on('error', rej); dl.start(); });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const out = dl.savePath || savePath;
  const ok = fs.statSync(out).size === sc.size && fs.readFileSync(out).equals(body(sc.size));
  srv.closeAllConnections(); srv.close();
  await new Promise((r) => setTimeout(r, 50)); // the last sockets close
  fs.rmSync(dir, { recursive: true, force: true });
  if (!ok) throw new Error(name + ': the file differs');
  return { ms, conns: st.conns, requests: st.requests, extra: Math.max(0, received / sc.size - 1) }; // extra: fetched more than once
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

async function main() {
  const runs = Number(process.argv[2] || 5);
  const names = process.argv[3] ? process.argv[3].split(',') : Object.keys(SCENARIOS);
  const connections = Number(process.env.CONNS || 8);
  const rows = {};
  for (const name of names) {
    const r = [];
    for (let i = 0; i < runs; i++) r.push(await once(name, connections));
    rows[name] = { ms: Math.round(median(r.map((x) => x.ms))), min: Math.round(Math.min(...r.map((x) => x.ms))), max: Math.round(Math.max(...r.map((x) => x.ms))),
      conns: median(r.map((x) => x.conns)), requests: median(r.map((x) => x.requests)), extraPercent: Math.round(median(r.map((x) => x.extra)) * 1000) / 10 };
    console.log(name.padEnd(14), JSON.stringify(rows[name]));
  }
  const use = process.resourceUsage(); // the test server's share included: compare two versions, not absolute numbers
  rows.process = { cpuMs: Math.round((use.userCPUTime + use.systemCPUTime) / 1000), peakMB: Math.round(use.maxRSS / 1024) };
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(rows, null, 1));
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { SCENARIOS, once };
