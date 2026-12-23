'use strict';
// NovaDM's download engine against servers, disks and moments that go wrong. Each case may end in two ways only: the
// exact file, or a clear error. A wrong or short file marked as finished is the worst a download manager can do.
// With --strict (pull requests) one wrong case fails the run; at night it is filed as an issue.
//   node tools/qc-downloads.js [--strict] [--group content,connection,sizes,versions,compression,disk,kills,limits] [--out findings.json]
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const { HttpDownload } = require('../src/main/download/http');
const { RateLimiter } = require('../src/main/download/limiter');
const { Transport } = require('../src/main/transport');

const MB = 1024 * 1024;
const FILE = crypto.randomBytes(6 * MB);
const OTHER = crypto.randomBytes(6 * MB); // another file of the same size
const PAGE = Buffer.from('<!doctype html><title>Sign in</title><p>Please sign in to download this file.</p>');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A server: `answer(req, res, n)` may take over a request (return true); the rest get the file, with ranges. */
function serve(answer = () => false, { body = FILE, etag = '"one"', type = 'application/zip', pause = 1 } = {}) {
  let n = 0;
  const server = http.createServer((req, res) => {
    n++;
    res.on('error', () => {}); // the client may be gone
    if (answer(req, res, n) === true) return;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const same = !req.headers['if-range'] || req.headers['if-range'] === etag;
    const a = m && same ? Number(m[1]) : 0;
    const b = m && same && m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
    const head = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': b - a + 1, ...(etag ? { etag } : {}) };
    if (m && same) head['content-range'] = `bytes ${a}-${b}/${body.length}`;
    res.writeHead(m && same ? 206 : 200, head);
    let at = a;
    const step = () => { // 64 KB at a time, so there is a middle to interrupt
      if (res.destroyed) return;
      if (at > b) { res.end(); return; }
      const next = Math.min(at + 65536, b + 1);
      res.write(body.subarray(at, next)); at = next; setTimeout(step, pause);
    };
    step();
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}/file.zip`, end: () => { server.closeAllConnections(); server.close(); } })));
}

// NovaDM's own connections, as for every download after the first request; no Electron needed.
const session = { getUserAgent: () => 'NovaDM test', cookies: { get: async () => [] }, resolveProxy: async () => 'DIRECT', resolveHost: async (h) => ({ endpoints: [{ address: h }] }) };
const transport = () => new Transport({ session, settings: { get: (k) => (k === 'downloadTransport' ? 'direct' : undefined) } });

const engine = (url, savePath, opts = {}) => new HttpDownload({ id: 'qc', url, savePath, connections: 6, transport: transport(), session, timeoutMs: 4000, retries: 2, checkpointMs: 100, ...opts });

/** Runs a download to its end: { state: 'done' | 'error' | 'hang', error, file }. */
function finish(dl, ms = 45000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { Promise.resolve(dl.pause()).catch(() => {}); resolve({ state: 'hang', error: `not finished after ${ms / 1000} s` }); }, ms); // it is given up on anyway
    const end = (state) => (e) => { clearTimeout(timer); resolve({ state, error: e && e.message, file: dl.savePath }); };
    dl.on('done', end('done')); dl.on('error', end('error'));
    dl.start();
  });
}

/** '' when the end is right. allow: contents that are right for this case, the file by default; must: nothing is wrong enough here to give up. */
function judge(r, allow = [FILE], must = false) {
  if (r.state === 'hang') return r.error;
  if (r.state === 'error') return !r.error ? 'it stopped without saying why' : must ? `it gave up although the file could be had (${r.error})` : '';
  const got = fs.existsSync(r.file) ? fs.readFileSync(r.file) : null;
  if (!got) return 'marked as finished, but there is no file';
  if (allow.some((x) => x.equals(got))) return '';
  return got.equals(PAGE) ? 'a sign-in page was saved as the file and marked as finished' : `a wrong file was marked as finished (${got.length} of ${FILE.length} bytes)`;
}

/** Marks a case whose download has to succeed: an error is wrong too. */
const must = (run) => Object.assign((dir) => run(dir, true), { must: true });
const simple = (answer, opts, allow) => async (dir, sure) => {
  const s = await serve(answer, opts);
  try { return judge(await finish(engine(s.url, path.join(dir, 'file.zip'))), allow, sure); } finally { s.end(); }
};
/** Stops a download in the middle, lets `change` happen, and goes on with a new engine, as after a restart. */
const resumed = (change, opts = {}, allow) => async (dir, sure) => {
  const state = { answer: () => false };
  const s = await serve((...a) => state.answer(...a), opts);
  try {
    const save = path.join(dir, 'file.zip');
    const first = engine(s.url, save);
    first.on('error', () => {}); first.start(); // stopped below
    for (let i = 0; i < 400 && first.received < MB; i++) await sleep(5);
    await first.pause();
    change(state, dir, save);
    const second = engine(s.url, save);
    const r = await finish(second);
    return judge(r, allow, sure);
  } finally { s.end(); }
};
const page = (status = 200, body = PAGE, type = 'text/html; charset=utf-8') => (req, res) => { res.writeHead(status, { 'content-type': type, 'content-length': body.length }); res.end(body); return true; };
const later = (n0, f) => (req, res, n) => (n > n0 ? f(req, res, n) : false);
const zipped = zlib.gzipSync(FILE);

const GROUPS = {
  content: {
    'a sign-in page instead of the file': simple(page()),
    'a JSON error instead of the file': simple(page(200, Buffer.from('{"error":"limit reached"}'), 'application/json'), {}, []),
    'a sign-in page when the download is resumed': resumed((s) => { s.answer = page(); }),
    'a sign-in page for one part': must(simple(later(2, (req, res, n) => (n === 3 ? page()(req, res) : false)))),
    'a sign-in page labelled as a part': must(simple(later(1, (req, res, n) => { if (n !== 3) return false; const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range); res.writeHead(206, { 'content-type': 'text/html', 'content-range': `bytes ${m[1]}-${Number(m[1]) + PAGE.length - 1}/${PAGE.length}`, 'content-length': PAGE.length }); res.end(PAGE); return true; }))),
  },
  connection: {
    // Not the first one: after that NovaDM goes on through Chromium's network, which is not here.
    'three connections reset at their start': must(simple((req, res, n) => { if (n < 2 || n > 4) return false; res.socket.resetAndDestroy(); return true; })),
    'reset at once, every time': simple((req, res) => { res.socket.resetAndDestroy(); return true; }),
    'a part that only trickles in': must(simple((req, res, n) => {
      if (n !== 3) return false;
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || 'bytes=0-'); let at = Number(m[1]); const end = Number(m[2] || FILE.length - 1);
      res.writeHead(206, { 'content-type': 'application/zip', 'content-range': `bytes ${at}-${end}/${FILE.length}`, 'content-length': end - at + 1, etag: '"one"' });
      const t = setInterval(() => { if (res.destroyed || at > end) { clearInterval(t); return res.end(); } res.write(FILE.subarray(at, Math.min(at + 16384, end + 1))); at += 16384; }, 100); return true;
    })),
  },
  sizes: {
    'no size, sent whole': must(simple((req, res) => { res.writeHead(200, { 'content-type': 'application/zip' }); res.end(FILE); return true; })),
    'no size, cut in the middle': simple((req, res) => { res.writeHead(200, { 'content-type': 'application/zip' }); res.write(FILE.subarray(0, 2 * MB), () => setTimeout(() => res.destroy(), 50)); return true; }),
    'size given, connection closed early every time': simple((req, res) => { res.writeHead(200, { 'content-type': 'application/zip', 'content-length': FILE.length }); res.write(FILE.subarray(0, MB), () => setTimeout(() => res.destroy(), 50)); return true; }),
    'more bytes than the size says': simple((req, res) => { const { socket } = res; socket.write(`HTTP/1.1 200 OK\r\ncontent-type: application/zip\r\ncontent-length: ${FILE.length}\r\nconnection: close\r\n\r\n`); socket.write(FILE); socket.end(Buffer.alloc(5000)); return true; }),
    'every third part cut short': must(simple((req, res, n) => { if (n % 3) return false; const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || 'bytes=0-'); const a = Number(m[1]); const b = Number(m[2] || FILE.length - 1); res.writeHead(206, { 'content-range': `bytes ${a}-${b}/${FILE.length}`, 'content-length': b - a + 1 }); res.write(FILE.subarray(a, a + 20000), () => setTimeout(() => res.destroy(), 10)); return true; })),
  },
  versions: {
    'no ETag and no date': must(simple(undefined, { etag: '' })),
    'a new ETag on every answer, the same file': must(simple((req, res) => { res.setHeader('etag', `"${Math.random()}"`); return false; }, { etag: '' })),
    // A different ETag alone counts as the same file on another server of a CDN (http.js isNewVersion); a different date too is another file.
    'another file of the same size on every second server': simple((req, res, n) => { if (n % 2) { res.setHeader('last-modified', 'Mon, 01 Jun 2026 10:00:00 GMT'); return false; } const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || 'bytes=0-'); const a = Number(m[1]); const b = Number(m[2] || OTHER.length - 1); res.writeHead(206, { etag: '"two"', 'last-modified': 'Tue, 02 Jun 2026 10:00:00 GMT', 'content-range': `bytes ${a}-${b}/${OTHER.length}`, 'content-length': b - a + 1 }); res.end(OTHER.subarray(a, b + 1)); return true; }, {}, [FILE, OTHER]),
    'the file was replaced before the resume': must(resumed((s) => { s.answer = (req, res) => { const m = req.headers['if-range'] === '"two"' || !req.headers['if-range'] ? /bytes=(\d+)-(\d*)/.exec(req.headers.range || '') : null; const a = m ? Number(m[1]) : 0; const b = m && m[2] ? Number(m[2]) : OTHER.length - 1; res.writeHead(m ? 206 : 200, { etag: '"two"', 'accept-ranges': 'bytes', 'content-length': b - a + 1, ...(m ? { 'content-range': `bytes ${a}-${b}/${OTHER.length}` } : {}) }); res.end(OTHER.subarray(a, b + 1)); return true; }; }, {}, [FILE, OTHER])),
  },
  compression: {
    // Asked for the plain file, a server may still compress: the saved file must be one or the other, whole.
    'compressed although not asked for': must(simple((req, res) => { res.writeHead(200, { 'content-type': 'application/zip', 'content-encoding': 'gzip', 'content-length': zipped.length }); res.end(zipped); return true; }, {}, [FILE, zipped])),
    'compressed and cut': simple((req, res) => { res.writeHead(200, { 'content-type': 'application/zip', 'content-encoding': 'gzip' }); res.write(zipped.subarray(0, MB), () => setTimeout(() => res.destroy(), 30)); return true; }),
  },
  disk: {
    'the folder disappears during the download': async (dir) => {
      const s = await serve(); const inside = path.join(dir, 'gone');
      try { const dl = engine(s.url, path.join(inside, 'file.zip')); const r = finish(dl); for (let i = 0; i < 400 && dl.received < MB; i++) await sleep(5); try { fs.rmSync(inside, { recursive: true, force: true }); } catch {} return judge(await r); } finally { s.end(); } // Windows refuses to remove it: then the download just finishes
    },
    'the disk is full after 1 MB, then has room again': must(async (dir, sure) => {
      const s = await serve(); const save = path.join(dir, 'file.zip'); const { write } = fs; let left = MB;
      fs.write = (fd, buf, off, len, pos, cb) => { left -= len; if (left < 0) return setImmediate(cb, Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }), 0); return write(fd, buf, off, len, pos, cb); };
      let full;
      try { full = await finish(engine(s.url, save)); } finally { fs.write = write; }
      try { return full.state !== 'error' || !full.error ? `a full disk ended as "${full.state}"` : fs.existsSync(save) ? 'a half file has the final name' : judge(await finish(engine(s.url, save)), [FILE], sure); } finally { s.end(); }
    }),
    'the folder can not be written': async (dir) => {
      const s = await serve(); const file = path.join(dir, 'a-file'); fs.writeFileSync(file, 'x'); // a file where the folder should be
      try { return judge(await finish(engine(s.url, path.join(file, 'sub', 'file.zip')))); } finally { s.end(); }
    },
    'a very long name from the server': must(async (dir, sure) => {
      const s = await serve((req, res) => { res.setHeader('content-disposition', `attachment; filename="${'long name '.repeat(80)}.zip"`); return false; });
      try { const r = await finish(engine(s.url, path.join(dir, 'file.zip'), { allowRename: true })); return judge(r, [FILE], sure) || (r.state === 'done' && path.dirname(r.file) !== dir ? 'the file left its folder' : ''); } finally { s.end(); }
    }),
    'a name that leads out of the folder': must(async (dir, sure) => {
      const s = await serve((req, res) => { res.setHeader('content-disposition', 'attachment; filename="../../../outside.zip"'); return false; });
      try { const r = await finish(engine(s.url, path.join(dir, 'file.zip'), { allowRename: true })); return judge(r, [FILE], sure) || (r.state === 'done' && path.dirname(r.file) !== dir ? 'the file left its folder' : ''); } finally { s.end(); }
    }),
    'the progress file is damaged': must(resumed((s, dir) => { for (const f of fs.readdirSync(dir)) if (f.endsWith('.meta')) fs.writeFileSync(path.join(dir, f), '{"segments":[{"start":0,"end":999'); })),
    'the half-finished file was cut': must(resumed((s, dir) => { for (const f of fs.readdirSync(dir)) if (f.endsWith('.part')) fs.truncateSync(path.join(dir, f), 1000); })),
  },
  kills: {
    'killed again and again while it runs, then finished': must(async (dir, sure) => {
      const s = await serve(undefined, { pause: 250 }); const save = path.join(dir, 'file.zip'); // slow enough to be caught in the middle
      const saved = () => { try { return JSON.parse(fs.readFileSync(`${save}.part.meta`, 'utf8')).segments.reduce((n, x) => n + x.done, 0); } catch { return 0; } }; // none yet
      try {
        let caught = 0; let kills = 0;
        while (kills < 25 && !fs.existsSync(save)) {
          const p = spawn(process.execPath, [__filename, '--child', s.url, save], { cwd: root, stdio: 'ignore' });
          const ended = new Promise((r) => { p.on('exit', r); });
          const before = saved();
          await Promise.race([ended, sleep(600 + Math.random() * 900)]);
          p.kill('SIGKILL'); await ended; kills++;
          if (saved() > before) caught++; // this one got further before it was killed
        }
        // The file as the last program left it, or finished now from what is there.
        const why = fs.existsSync(save) ? judge({ state: 'done', file: save }) : judge(await finish(engine(s.url, save)), [FILE], sure);
        console.log(`      ${caught} of ${kills} kills came after new progress`);
        return why || (caught < 3 ? `the test itself caught only ${caught} of ${kills} kills after some progress` : '');
      } finally { s.end(); }
    }),
  },
  limits: {
    'a speed limit of 2 MB/s, kept within 15 %': must(async (dir, sure) => {
      const s = await serve(); const limiter = new RateLimiter(2 * MB);
      try { const t0 = Date.now(); const why = judge(await finish(engine(s.url, path.join(dir, 'file.zip'), { limiter })), [FILE], sure); const took = (Date.now() - t0) / 1000; // the first second's worth comes at once
        return why || (took < 2 * 0.85 || took > 3 * 1.15 ? `6 MB took ${took.toFixed(1)} s, expected 2 to 3 s` : ''); } finally { s.end(); }
    }),
    'the limit is changed during the download': must(async (dir, sure) => {
      const s = await serve(); const limiter = new RateLimiter(256 * 1024);
      try { const dl = engine(s.url, path.join(dir, 'file.zip'), { limiter }); const r = finish(dl); await sleep(1500); const slow = dl.received; limiter.setRate(0); const t0 = Date.now(); const why = judge(await r, [FILE], sure); const took = Date.now() - t0;
        return why || (slow > 1.2 * MB ? `${Math.round(slow / 1024)} KB in 1.5 s at a limit of 256 KB/s` : took > 8000 ? `still slow after the limit was removed (${took} ms)` : ''); } finally { s.end(); }
    }),
  },
};

async function main() {
  const { arg, git, annotation, strict } = require('./qc');
  const groups = arg('--group', Object.keys(GROUPS).join(',')).split(',');
  const findings = []; const rows = [];
  for (const g of groups) {
    for (const [name, run] of Object.entries(GROUPS[g])) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-dl-'));
      const t0 = Date.now();
      let why;
      try { why = await run(dir); } catch (e) { why = `the engine threw: ${e.message}`; }
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} // Windows may still hold a file; the runner is thrown away
      rows.push(`| ${g} | ${name} | ${why || 'right'} | ${((Date.now() - t0) / 1000).toFixed(1)} s |`);
      console.log(`${why ? 'WRONG' : 'ok   '} ${g}: ${name}${why ? `: ${why}` : ''}`);
      if (why) findings.push({ check: `downloads-${g}`, rule: name, file: 'src/main/download/http.js', line: 1, severity: 'medium', message: `${process.platform === 'win32' ? 'Windows' : 'Linux'}, ${name}: ${why}.` });
    }
  }
  for (const f of findings) console.log(annotation(f));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Downloads when things go wrong\n\n| Group | Case | Result | Time |\n|---|---|---|---|\n${rows.join('\n')}\n\n`);
  if (arg('--out')) fs.writeFileSync(arg('--out'), JSON.stringify({ commit: git('rev-parse', 'HEAD').trim(), group: 'downloads', checks: groups.map((g) => `downloads-${g}`), findings }));
  strict(findings, () => true);
  process.exit(); // a stuck engine may leave a timer behind
}

if (process.argv[2] === '--child') engine(process.argv[3], process.argv[4]).start();
else if (require.main === module) main().catch((e) => { console.error(e.stack || e); process.exit(1); });

module.exports = { judge, FILE, PAGE };
