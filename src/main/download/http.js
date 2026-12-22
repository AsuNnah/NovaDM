'use strict';
// Multi-connection HTTP download, engine v2.
//
//  - The first request (no probe) becomes connection #1; extra connections split work off it.
//  - All connections at once; a 403 on an extra connection means "server connection limit" (hold), 429/503 back off
//    (Retry-After) and are tried again later.
//  - Work stealing by time left (bytes left / speed), minimum split size, 5 s cooldown per victim.
//  - Per-connection write cache (1 MB), positional writes into one preallocated .part file.
//  - Checkpoint every 30 s / 64 MB: flush caches, fdatasync, then save progress atomically. A resume
//    sends If-Range with the saved ETag/Last-Modified and starts over if the file changed.
//  - Extra connections use the direct transport (no 6-per-server cap) when the server is HTTP/1.x.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const net = require('../net');
const util = require('../util');
const { fmtSize } = require('../../ui/format');
const { retryAfterMs } = util;
const { allow } = require('./limiter');
const { HttpError } = net;

const MIN_PART = 512 * 1024; // smallest piece worth giving to another connection
const WRITE_CHUNK = 1024 * 1024; // write cache per connection
const CHECKPOINT_MS = 30000;
const CHECKPOINT_BYTES = 64 * 1024 * 1024;
const STEAL_SECONDS = 3; // a finished connection only helps parts with more than this much time left
const GROW_STEAL_SECONDS = 1.5; // a new connection may take work from parts with this much time left
const STEAL_COOLDOWN_MS = 5000;
const TICK_MS = 250;
const SHED_AFTER_MS = 2000; // a crawling connection is judged after this long
const SAMPLE = 64 * 1024; // bytes compared to see whether a mirror has the same file
const SAMPLE_MS = 50; // received bytes are counted in steps of this long
const RAISE_MS = 30000; // after "server busy": wait this long before trying one more connection
const BROWSER_H1_CAP = 6; // Chromium's per-server limit for HTTP/1.1

const TEXT_PAGE = /^(x?html?|php\d?|aspx?|jsp|cgi|do|json|xml|txt|md|js|css|csv|svg|com|org|net)$/; // names whose content may well be text or a page

class HttpDownload extends EventEmitter {
  /**
   * @param {object} opts
   *   id, savePath, sources [url, ...] (first is primary, rest mirrors), headers, session, transport,
   *   connections (max), limiter (global), taskLimiter (per download), retries, retryDelayMs, timeoutMs,
   *   size (known size, optional), allowRename, minSplitBytes,
   *   openConn (tests): replaces both transports
   */
  constructor(opts) {
    super();
    this.id = opts.id;
    this.setSavePath(opts.savePath);
    this.sources = opts.sources && opts.sources.length ? opts.sources.slice() : [opts.url];
    this.headers = opts.headers || {};
    this.session = opts.session;
    this.transport = opts.transport || null;
    this.maxConnections = Math.min(32, Math.max(1, opts.connections || 8));
    this.limiter = opts.limiter;
    this.taskLimiter = opts.taskLimiter || null;
    this.retries = opts.retries ?? 10;
    this.retryDelayMs = opts.retryDelayMs ?? 3000;
    this.timeoutMs = opts.timeoutMs ?? 30000;
    this.openConn = opts.openConn || null;
    this.allowRename = !!opts.allowRename;
    this.reserved = opts.reserved || null; // () => Set of lower-case paths other unfinished downloads use
    this.minPart = opts.minSplitBytes || MIN_PART;
    this.checkpointMs = opts.checkpointMs || CHECKPOINT_MS;
    this.checkpointBytes = opts.checkpointBytes || CHECKPOINT_BYTES;
    this.raiseFirstMs = opts.raiseMs || RAISE_MS;
    this.raiseMs = this.raiseFirstMs;
    this.relink = opts.relink || null; // a fresh link for a refused YouTube one (manager.js)

    this.home = this.sources[0]; // the server the headers were given for
    this.mirrors = this.sources.splice(1); // used once they prove to be the same file (checkMirrors)

    this.size = opts.size ?? -1;
    this.resumable = false;
    this.validator = null; // { etag, lastModified }
    this.httpMajor = 1;
    this.state = 'queued';
    this.error = null;
    this.segments = []; // { start, end (exclusive, Infinity = unknown), done (written), got (received), conn, lastSteal }
    this.conns = new Set();
    this.fd = null;
    this.cap = 1; // current connection target (slow start)
    this.holdUntil = 0; // after 429/503: don't open new connections before this time
    this.raisedAt = 0;
    this.refusedAt = 0; // the server said "busy" and the target went down (see raiseAgain)
    this.connectMs = 0;
    this._srcIdx = 0;
    this._stopping = false;
    this._lastEmit = 0;
    this._speedSamples = [];
    this._sinceCheckpoint = 0;
    this._lastCheckpoint = 0;
    this._tick = null;
    this._finishing = false;
    this._doneResolve = null;
  }

  setSavePath(p) {
    this.savePath = p;
    this.partPath = p + '.part';
    this.metaPath = p + '.part.meta';
  }

  get received() { return this.segments.reduce((s, x) => s + x.got, 0); }

  // ---- lifecycle ---------------------------------------------------------------------------------

  async start() {
    if (this.state === 'downloading' || this.state === 'connecting') return;
    this._stopping = false;
    this.error = null;
    this.state = 'connecting';
    this.emitUpdate(true);
    try {
      const first = await this.prepare();
      if (this._stopping) { if (first && first.conn) first.conn.abort(); this.closeFd(); return; }
      this.state = 'downloading';
      await this.run(first);
      if (this._stopping) return;
      await this.finish();
    } catch (err) {
      if (!this._stopping) this.fail(err);
    }
  }

  async prepare() {
    fs.mkdirSync(path.dirname(this.savePath), { recursive: true });
    const meta = this.loadMeta();
    if (meta) {
      const resumed = await this.tryResume(meta);
      if (resumed) return resumed;
    }
    return this.freshStart();
  }

  // Fresh download: the first response (Range: bytes=0-) is kept and streams as connection #1.
  async freshStart() {
    this.segments = [];
    const url = this.sources[0];
    // An empty file has no byte 0, so some servers (S3) refuse every range with 416: ask once without one (AU-21).
    const conn = await this.requestWithRetry(url, { range: 'bytes=0-', first: true })
      .catch((err) => { if (err.status === 416) return this.requestWithRetry(url, { first: true }); throw err; });
    this.stopIfStopped(conn);
    this.refusePage(conn);
    const h = conn.headers;
    const cr = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(h['content-range'] || '');
    if (conn.status === 206 && cr) {
      this.size = cr[3] === '*' ? -1 : Number(cr[3]);
      this.resumable = this.size > 0 && Number(cr[1]) === 0;
    } else {
      const cl = Number(h['content-length']);
      this.size = cl > 0 ? cl : -1;
      this.resumable = this.size > 0 && /\bbytes\b/i.test(h['accept-ranges'] || '');
    }
    if (conn.status === 206 && cr && Number(cr[1]) !== 0) { conn.abort(); throw new Error('Server sent the wrong part of the file'); }
    this.validator = { etag: h.etag || '', lastModified: h['last-modified'] || '' };
    // Stamped with the time of the answer: the date says nothing about the file (see isNewVersion).
    this.validator.stamped = Math.abs(Date.parse(h['last-modified']) - Date.parse(h.date)) < 5000;
    this.applyServerName({ mime: (h['content-type'] || '').split(';')[0].trim().toLowerCase(), disposition: h['content-disposition'] || '' });
    this.checkFreeSpace();
    this.fd = fs.openSync(this.partPath, 'w');
    if (this.size > 0) { try { fs.ftruncateSync(this.fd, this.size); } catch {} }
    const seg = this.newSegment(0, this.size > 0 ? this.size : Infinity);
    this.saveMeta(); // progress file exists from the start
    return { conn, seg };
  }

  // Resume: request the first unfinished part with If-Range; a full (200) answer means the file changed.
  async tryResume(meta) {
    let st;
    try { st = fs.statSync(this.partPath); } catch { return null; }
    // 0.1.0 progress files didn't preallocate, so their .part may be shorter than the file.
    if (meta.size > 0 && st.size !== meta.size && !(meta.legacy && st.size <= meta.size)) return null;
    const segs = meta.segments.map((s) => ({ start: s.start, end: s.end === -1 ? Infinity : s.end, done: s.done, got: s.done, conn: null, lastSteal: 0 }));
    if (!segs.length || !meta.resumable) return null;
    const covered = segs.slice().sort((a, b) => a.start - b.start);
    for (let i = 1; i < covered.length; i++) if (covered[i].start !== covered[i - 1].end) return null; // gaps: start over
    this.size = meta.size; this.resumable = true; this.validator = meta.validator || null;
    this.segments = covered;
    const first = this.segments.find((s) => s.start + s.done < s.end);
    if (!first) { this.openPart(); return { conn: null, seg: null }; }
    const headers = {};
    // A weak tag (W/"…") never matches in If-Range: the server would send the whole file again.
    const v = this.validator || {};
    const same = v.etag && !v.etag.startsWith('W/') ? v.etag : v.lastModified;
    if (same) headers['if-range'] = same;
    const from = first.start + first.done;
    const conn = await this.requestWithRetry(this.sources[0], { range: `bytes=${from}-${first.end - 1}`, first: true, extraHeaders: headers });
    this.stopIfStopped(conn);
    this.refusePage(conn); // the half-finished file stays for a later try
    if (conn.status === 200 || !rangeMatches(conn.headers, from, meta.size) || this.isNewVersion(conn.headers)) {
      // File changed on the server (or ranges dropped, or another part or file came back): start over.
      conn.abort();
      try { fs.rmSync(this.partPath, { force: true }); } catch {}
      return null;
    }
    this.openPart();
    return { conn, seg: first };
  }

  // Paused or cancelled while this request waited: a newer engine may own the files by now (AU-03).
  stopIfStopped(conn) {
    if (this._stopping) { conn.abort(); throw new Error('stopped'); }
  }

  /** A sign-in page, an error page or a JSON message instead of the file: never saved as the file. */
  refusePage(conn) {
    const h = conn.headers;
    if (!/^\s*(text\/html|application\/(xhtml|json|problem\+json))/i.test(h['content-type'] || '') || /attachment|filename/i.test(h['content-disposition'] || '')) return;
    const ext = util.extOf(path.basename(this.savePath));
    if (!ext || TEXT_PAGE.test(ext)) return; // a page is what was asked for, or could be
    conn.abort();
    throw Object.assign(new Error('The server sent a web page instead of the file: it may want you to sign in, or the link is no longer valid. Open the download page and use “Refresh link”.'), { code: 'LINK_EXPIRED' });
  }

  openPart() {
    this.fd = fs.openSync(this.partPath, 'r+');
    if (this.size > 0 && fs.fstatSync(this.fd).size < this.size) { try { fs.ftruncateSync(this.fd, this.size); } catch {} }
  }

  newSegment(start, end) {
    const s = { start, end, done: 0, got: 0, conn: null, lastSteal: 0 };
    this.segments.push(s);
    return s;
  }

  // ---- connections ------------------------------------------------------------------------------

  nextSource() {
    const u = this.sources[this._srcIdx % this.sources.length];
    this._srcIdx++;
    return u;
  }

  async request(url, opts) {
    const conn = await this.requestOnce(url, opts);
    const fresh = conn.status === 403 && this.relink ? await this.relink(url) : '';
    if (!fresh || this._stopping) return conn;
    conn.abort();
    this.sources = this.sources.map((u) => (u === url ? fresh : u));
    return this.requestOnce(fresh, opts);
  }

  /** Open one request, choosing the transport. */
  async requestOnce(url, { range, first = false, extraHeaders = {}, direct = null }) {
    const keep = net.keepsSecrets(this.home, url) || url === this.sources[0];
    const headers = { ...Object.fromEntries(Object.entries(this.headers).filter(([k]) => keep || !net.SECRET_HEADER.test(k))), ...extraHeaders };
    const timeoutMs = this.connectMs ? Math.min(this.timeoutMs, Math.max(8000, this.connectMs * 5)) : this.timeoutMs;
    if (this.openConn) return this.openConn(url, { session: this.session, headers, range, timeoutMs });
    const useDirect = direct != null ? direct
      : this.transport && (first ? this.transport.mode() === 'direct' : this.transport.useDirect(url) && (this.transport.mode() === 'direct' || this.httpMajor < 2));
    if (this.transport) return this.transport.open(url, { session: this.session, headers, range, timeoutMs, direct: useDirect, firstConnection: first });
    return net.open(url, { session: this.session, headers, range, timeoutMs });
  }

  async requestWithRetry(url, opts) {
    let lastErr;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (this._stopping) throw new Error('stopped');
      const t0 = Date.now();
      try {
        const conn = await this.request(url, opts);
        if (conn.status >= 400) {
          conn.abort();
          const err = new HttpError(conn.status);
          err.retryAfter = retryAfterMs(conn.headers['retry-after']);
          throw err;
        }
        if (opts.first) {
          this.connectMs = Date.now() - t0;
          const v = conn.res && (conn.res.httpVersionMajor || Number(String(conn.res.httpVersion || conn.httpVersion || '1').split('.')[0]));
          this.httpMajor = v || 1;
        }
        return conn;
      } catch (err) {
        lastErr = err;
        if (err instanceof HttpError && err.fatal) throw classifyFatal(err, this.received);
        await this.sleep(err.retryAfter || this.backoffMs(attempt));
      }
    }
    throw lastErr;
  }

  /**
   * Mirrors join the sources when the middle and the end of their file equal the first source's (the same size
   * alone let two files be mixed). shortcut: two versions that differ only elsewhere still pass, compare more places if that is seen.
   */
  async checkMirrors() {
    const at = [Math.floor(this.size / 2), Math.max(0, this.size - SAMPLE)];
    const read = async (url, from) => {
      const conn = await this.request(url, { range: `bytes=${from}-${Math.min(this.size, from + SAMPLE) - 1}` });
      if (conn.status !== 206 || !rangeMatches(conn.headers, from, this.size)) { conn.abort(); throw new Error('no such part'); }
      return net.readBody(conn, SAMPLE);
    };
    const own = await Promise.all(at.map((from) => read(this.sources[0], from)));
    await Promise.all(this.mirrors.map(async (url) => {
      const theirs = await Promise.all(at.map((from) => read(url, from)));
      if (theirs.every((b, i) => b.equals(own[i]))) this.sources.push(url);
    }).map((p) => p.catch(() => {}))); // a mirror that doesn't answer isn't used
  }

  activeConns() { return [...this.conns].filter((c) => !c.closed).length; }

  capLimit() {
    let cap = this.resumable && this.size > 0 ? this.maxConnections : 1;
    // Extra connections through the browser stack on HTTP/1.1 can't exceed Chromium's per-server limit.
    const directOk = this.openConn || (this.transport && this.transport.useDirect(this.sources[0]) && (this.transport.mode() === 'direct' || this.httpMajor < 2));
    if (!directOk && this.httpMajor < 2) cap = Math.min(cap, BROWSER_H1_CAP);
    return cap;
  }

  async run(first) {
    this._lastCheckpoint = Date.now();
    const finished = new Promise((r) => { this._doneResolve = r; });
    this._tick = setInterval(() => this.tick(), TICK_MS);
    if (first && first.conn) this.startConnection(first.seg, first.conn);
    // On resume, other unfinished parts are picked up as the slow start opens connections.
    // All connections at once, each on its own part (as Mister Download Manager does): a slow start lost seconds
    // on servers that cap each connection or answer slowly. A server that refuses extra connections still lowers it.
    const cap = Math.max(1, this.capLimit());
    // A slow mirror doesn't hold the others up: it joins when it has answered.
    if (this.resumable && this.size > 0 && this.mirrors.length) {
      const check = this.checkMirrors().catch(() => {});
      if (cap > 1) await Promise.race([check, finished, this.sleep(3000)]);
    }
    this.cap = cap;
    this.fillConnections();
    this.checkDone();
    await finished;
    clearInterval(this._tick); this._tick = null;
  }

  // Controller: connections, checkpoints, progress.
  tick() {
    if (this._stopping || this._finishing) return;
    const now = Date.now();
    const limit = this.capLimit();
    this.fillConnections();
    const active = this.activeConns();
    this.raiseAgain(now, limit);
    this.shedSlow(now);
    if (now - this._lastCheckpoint >= this.checkpointMs || this._sinceCheckpoint >= this.checkpointBytes) this.checkpoint().catch((err) => { if (!this._stopping) this.fail(err); });
    this.emitUpdate();
  }

  // "Server busy" (429/503) can last a moment: after a stable while, try one more connection, and the next one sooner.
  // Refused again (lowerCap): wait twice as long.
  raiseAgain(now, limit) {
    if (!this.refusedAt || now < this.holdUntil || now - this.refusedAt < this.raiseMs) return;
    if (this.cap >= limit) { this.refusedAt = 0; return; }
    if (this.activeConns() < this.cap) return; // not even the current number is in use
    if (this.raisedAt) this.raiseMs = Math.max(this.raiseMs / 2, 500); // the last one held
    this.cap++;
    this.raisedAt = this.refusedAt = now;
    this.fillConnections();
  }

  lowerCap(cap, busy) {
    this.cap = Math.max(1, Math.min(this.cap, cap));
    if (!busy) { this.refusedAt = 0; return; } // 403: a fixed limit, asking again won't help
    this.raiseMs = Math.max(this.raiseFirstMs, this.raisedAt ? Math.min(this.raiseMs * 2, 300000) : 0);
    this.raisedAt = 0;
    this.refusedAt = Date.now();
  }

  // A connection that crawls next to fast ones (a slow server behind a load balancer, a bad route) reconnects for the
  // rest of its part: after 2 s, under a quarter of the best speed one connection reached, with over 2 s of its own work left
  // (as Mister Download Manager does). Not under a speed limit, where slow is on purpose.
  shedSlow(now) {
    if ((this.limiter && this.limiter.rate > 0) || (this.taskLimiter && this.taskLimiter.rate > 0) || !this.resumable) return;
    const live = [...this.conns].filter((c) => !c.closed && c.abort && c.speed > 0);
    if (!live.length) return;
    this.bestConnSpeed = Math.max(this.bestConnSpeed || 0, ...live.map((c) => c.speed)); // see sample()
    this.bestTotalSpeed = Math.max(this.bestTotalSpeed || 0, this.recentSpeed(1000));
    // On a shared line each connection gets its share: the bar is never above the best total split among those receiving.
    const best = Math.min(this.bestConnSpeed, this.bestTotalSpeed / live.length);
    for (const c of live) {
      const remain = c.seg.end - (c.seg.start + c.seg.got);
      if (now - c.pumpSince >= SHED_AFTER_MS && c.speed * 4 < best && remain / c.speed > SHED_AFTER_MS / 1000) c.abort();
    }
  }

  // Open connections up to the current target: unassigned parts first, then split the slowest.
  fillConnections() {
    if (this._stopping || this._finishing) return;
    while (this.activeConns() < this.cap && Date.now() >= this.holdUntil) {
      const seg = this.pickWork(GROW_STEAL_SECONDS);
      if (!seg) break;
      this.startConnection(seg, null);
    }
  }

  pickWork(minSeconds = STEAL_SECONDS) {
    const free = this.segments.find((s) => !s.conn && s.start + s.got < s.end);
    if (free) return free;
    if (!this.resumable) return null;
    return this.stealFrom(minSeconds);
  }

  // Take half of the remaining work of the part with the most time left. The cooldown only applies
  // when a finished connection helps another (prevents thrashing at the end); slow-start growth is
  // paced by the cap.
  stealFrom(minSeconds = STEAL_SECONDS) {
    const now = Date.now();
    const cooldown = minSeconds >= STEAL_SECONDS ? STEAL_COOLDOWN_MS : 0;
    let victim = null; let worst = minSeconds;
    for (const s of this.segments) {
      if (!s.conn || s.end === Infinity || now - s.lastSteal < cooldown) continue;
      const remain = s.end - (s.start + s.got);
      if (remain < this.minPart * 2) continue;
      const sp = s.conn.speed || 0;
      const secs = sp > 0 ? remain / sp : minSeconds + 1 + remain / 1e9;
      if (secs > worst) { worst = secs; victim = s; }
    }
    if (!victim) return null;
    const from = victim.start + victim.got;
    const mid = from + Math.floor((victim.end - from) / 2);
    const fresh = this.newSegment(mid, victim.end);
    victim.end = mid;
    victim.lastSteal = now;
    fresh.lastSteal = now;
    return fresh;
  }

  startConnection(seg, initial) {
    const c = { seg, speed: 0, samples: [], buf: [], bufLen: 0, bufStart: 0, writeChain: Promise.resolve(), closed: false, abort: null, retries: 0, direct: !!(initial && initial.transport === 'direct') };
    seg.conn = c;
    this.conns.add(c);
    this.runConnection(c, initial).catch((err) => {
      // A dead link (403/410 after data, 404...) or a full disk ends the download. Other errors end
      // only this connection while others are still running (they pick up its part).
      if (this._stopping || this._finishing) return;
      const fatal = (err instanceof HttpError && err.fatal) || ['LINK_EXPIRED', 'NO_SPACE', 'ENOSPC', 'WRONG_PART'].includes(err && err.code); // WRONG_PART: after its retries
      if (fatal || this.activeConns() <= 1) this.fail(err);
      else if (!c.total) this.lowerCap(this.activeConns() - 1, true); // never got a byte: the server takes no more connections
    }).finally(() => {
      c.closed = true;
      this.conns.delete(c);
      if (c.seg && c.seg.conn === c) c.seg.conn = null;
      if (!this._stopping) { this.fillConnections(); this.checkDone(); }
    });
  }

  async runConnection(c, initial) {
    let conn = initial;
    let url = this.sources[0];
    while (!this._stopping) {
      const seg = c.seg;
      if (seg.start + seg.got >= seg.end) {
        await this.flushConn(c);
        // Done with this part: help the slowest connection, or stop.
        const next = this.pickWork();
        if (!next || this.activeConns() > this.cap) return;
        if (c.seg.conn === c) c.seg.conn = null;
        c.seg = next; next.conn = c;
        conn = null;
        continue;
      }
      try {
        if (!conn) {
          const from = seg.start + seg.got;
          const range = this.resumable && seg.end !== Infinity ? `bytes=${from}-${seg.end - 1}` : (from > 0 ? `bytes=${from}-` : undefined);
          url = this.nextSource();
          conn = await this.request(url, { range });
          c.skip = 0;
          c.direct = conn.transport === 'direct';
          if (conn.status >= 400) {
            conn.abort();
            const err = new HttpError(conn.status);
            err.retryAfter = retryAfterMs(conn.headers['retry-after']);
            throw err;
          }
          if (range && conn.status !== 206) {
            // The server ignores ranges: continue with one connection only. Asking for this part again would get
            // the whole file again, forever (AU-13). If the part before it is still reading its whole-file answer,
            // it reads on to this part's end; otherwise this answer is read from the start, skipping what we have.
            this.resumable = false; this.cap = 1;
            const prev = this.segments.find((s) => s !== seg && s.end === seg.start && s.conn && !s.conn.closed);
            if (prev) {
              conn.abort();
              seg.conn = null;
              prev.end = seg.end;
              this.segments.splice(this.segments.indexOf(seg), 1);
              return;
            }
            c.skip = from;
          } else if (range && !rangeMatches(conn.headers, from, this.size)) {
            conn.abort();
            throw Object.assign(new Error('Server sent the wrong part of the file'), { code: 'WRONG_PART' });
          } else if (range && url === this.sources[0] && this.isNewVersion(conn.headers)) {
            conn.abort();
            throw Object.assign(new Error('The file changed on the server during the download. Start it again to get the new one.'), { code: 'WRONG_PART' });
          }
        }
        await this.pump(c, conn);
        await this.flushConn(c); // a response stopped early (shedSlow): write its bytes before the next one moves bufStart
        conn = null;
        c.retries = 0;
      } catch (err) {
        conn = null;
        await this.flushConn(c).catch(() => {});
        if (this._stopping) return;
        const status = err instanceof HttpError ? err.status : 0;
        const others = this.activeConns() - 1;
        if ((status === 403 || status === 429 || status === 503) && others > 0) {
          // Too many connections for this server: hold at the current count and let others take this part.
          this.lowerCap(others, status !== 403);
          if (status !== 403) this.holdUntil = Date.now() + (err.retryAfter || 5000);
          return;
        }
        if (status === 429 || status === 503) this.holdUntil = Date.now() + (err.retryAfter || 5000);
        if (err instanceof HttpError && err.fatal) {
          // A mirror that is gone is left out; the first server decides whether the link still works.
          if (url !== this.sources[0]) { this.sources = this.sources.filter((u) => u !== url); continue; }
          throw classifyFatal(err, this.received);
        }
        if (!this.resumable && seg.got > 0) {
          // No ranges: the only way to retry is from the beginning.
          seg.got = 0; seg.done = 0; c.bufLen = 0; c.buf = [];
        }
        // Cut after new data (a server or proxy that drops long connections): go on from the byte reached at once.
        if (this.resumable && !status && seg.got - (seg.gotAtCut || 0) >= 256 * 1024) { seg.gotAtCut = seg.got; c.retries = 0; continue; }
        if (++c.retries > this.retries) throw err;
        await this.sleep(err.retryAfter || this.backoffMs(c.retries));
      }
    }
  }

  // Another ETag alone can be the same file on another machine of the server: the date must differ too.
  isNewVersion(h) {
    const v = this.validator || {};
    return !!(!v.stamped && v.etag && h.etag && v.etag !== h.etag && v.lastModified && h['last-modified'] && v.lastModified !== h['last-modified']);
  }

  // Stream one response into its part, honouring the part's (possibly shrinking) end.
  pump(c, conn) {
    return new Promise((resolve, reject) => {
      const seg = c.seg;
      let idle;
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(idle);
        c.abort = null;
        if (err) reject(err); else resolve();
      };
      const armIdle = () => { clearTimeout(idle); idle = setTimeout(() => { conn.abort(); done(new Error('Connection stalled')); }, this.timeoutMs); };
      c.abort = () => { conn.abort(); done(); };
      c.pumpSince = Date.now(); c.pumpBytes = 0;
      c.bufStart = seg.start + seg.got;
      armIdle();
      const res = conn.res;
      // Chunks are handled strictly in order, one at a time (speed limits make handling wait). The
      // stream can report 'end' while the last chunk is still waiting: end/error are handled after it.
      let chain = Promise.resolve();
      const handle = async (chunk) => {
        let off = 0;
        while (off < chunk.length && !settled) {
          if (c.skip > 0) { const k = Math.min(c.skip, chunk.length - off); c.skip -= k; off += k; continue; } // bytes we already have
          const n = await allow(this.taskLimiter, this.limiter, this.limiter || this.taskLimiter ? Math.min(chunk.length - off, 64 * 1024) : chunk.length - off);
          if (settled) return;
          let piece = chunk.subarray(off, off + n);
          off += n;
          const room = seg.end === Infinity ? piece.length : seg.end - (seg.start + seg.got);
          if (room <= 0) { conn.abort(); return done(); }
          if (piece.length > room) piece = piece.subarray(0, room);
          c.buf.push(piece); c.bufLen += piece.length;
          seg.got += piece.length;
          this._sinceCheckpoint += piece.length;
          this.sample(c, piece.length);
          if (c.bufLen >= WRITE_CHUNK) { await c.writeChain; if (settled) return; this.flushConn(c); } // a slow disk slows the network, not the memory
          if (seg.end !== Infinity && seg.start + seg.got >= seg.end) { conn.abort(); return done(); }
        }
        this.emitUpdate();
      };
      res.on('data', (chunk) => {
        if (settled) return;
        if (this._stopping) { conn.abort(); return done(); }
        clearTimeout(idle); // waiting for the disk or a speed limit isn't a stalled connection
        res.pause();
        chain = chain.then(() => handle(chunk)).then(() => {
          if (settled) return;
          armIdle();
          res.resume();
        }, (err) => { conn.abort(); done(err); });
      });
      const after = (fn) => { chain = chain.then(fn, fn); };
      res.on('end', () => after(() => {
        if (seg.end === Infinity) { seg.end = seg.start + seg.got; this.size = seg.end; return done(); }
        if (seg.start + seg.got >= seg.end) return done();
        done(new Error('Connection closed early'));
      }));
      res.on('error', (e) => after(() => done(seg.start + seg.got >= seg.end ? null : e)));
      res.on('aborted', () => after(() => done(seg.start + seg.got >= seg.end || this._stopping ? null : new Error('Connection aborted'))));
    });
  }

  // Write this connection's cache at its file position. Returns when written.
  flushConn(c) {
    if (!c.bufLen) return c.writeChain;
    const buf = c.buf.length === 1 ? c.buf[0] : Buffer.concat(c.buf, c.bufLen);
    const pos = c.bufStart;
    const seg = c.seg;
    c.buf = []; c.bufStart += buf.length; c.bufLen = 0;
    c.writeChain = c.writeChain.then(() => this.writeAt(pos, buf)).then(() => {
      // Only bytes that reached the file count as done (used for checkpoints/resume).
      seg.done = Math.max(seg.done, pos + buf.length - seg.start);
    });
    // The bytes after a failed write count as received: going on would leave a hole in the finished file.
    c.writeChain.catch((err) => { if (!this._stopping) this.fail(err); });
    return c.writeChain;
  }

  writeAt(pos, buf) {
    return new Promise((resolve, reject) => {
      let written = 0;
      const step = () => fs.write(this.fd, buf, written, buf.length - written, pos + written, (err, n) => {
        if (err) return reject(err);
        written += n;
        if (written < buf.length) step(); else resolve();
      });
      step();
    });
  }

  // Flush caches, force data to disk, then record progress. Progress never claims unwritten data.
  async checkpoint() {
    if (this._checkpointing || this.fd === null) return;
    this._checkpointing = true;
    try {
      await Promise.all([...this.conns].map((c) => this.flushConn(c)));
      if (this.fd === null) return; // paused meanwhile
      const parts = this.partsDone(); // what is written while the disk syncs isn't covered by this sync
      await util.syncFile(this, this.fd);
      if (this.fd !== null) this.saveMeta(parts);
      this._sinceCheckpoint = 0;
      this._lastCheckpoint = Date.now();
    } finally {
      this._checkpointing = false;
    }
  }

  checkDone() {
    if (this._finishing || this._stopping) return;
    const unfinished = this.segments.some((s) => s.start + s.done < s.end || s.end === Infinity);
    const working = this.activeConns() > 0;
    if (!unfinished && !working && this._doneResolve) { this._finishing = true; this._doneResolve(); }
    else if (!working && unfinished && this._doneResolve && !this.pickWorkPossible()) {
      // Nothing running and nothing can start: report instead of waiting forever.
      this._finishing = true;
      this.error = this.error || new Error('Download stopped before finishing');
      this._doneResolve();
    }
  }

  pickWorkPossible() {
    return Date.now() < this.holdUntil || this.segments.some((s) => !s.conn && s.start + s.got < s.end);
  }

  // ---- finishing / stopping --------------------------------------------------------------------

  async finish() {
    if (this.error) throw this.error;
    await Promise.all([...this.conns].map((c) => this.flushConn(c)));
    if (this.fd !== null) await util.syncFile(this, this.fd);
    this.closeFd();
    const total = this.segments.reduce((s, x) => s + x.done, 0);
    if (this.size > 0 && total < this.size) throw new Error('Incomplete download');
    if (this.size < 0) this.size = total;
    try { fs.truncateSync(this.partPath, this.size); } catch {}
    const { metaPath } = this;
    const at = util.moveInPlace(this.partPath, this.savePath);
    try { fs.rmSync(metaPath, { force: true }); } catch {}
    if (at !== this.savePath) { this.setSavePath(at); this.emit('renamed', at); }
    this.state = 'done';
    this.emit('done');
    this.emitUpdate(true);
  }

  /** Stop and keep progress. Resolves after caches are written and progress saved. */
  async pause() {
    if (this.state === 'error') return this._failing;
    if (this.state !== 'downloading' && this.state !== 'connecting') return;
    this.state = 'paused';
    await this.stopAll();
    this.emitUpdate(true);
  }

  async stopAll() {
    this._stopping = true;
    for (const c of this.conns) if (c.abort) try { c.abort(); } catch {}
    if (this._tick) { clearInterval(this._tick); this._tick = null; }
    if (this._doneResolve) this._doneResolve();
    await Promise.all([...this.conns].map((c) => this.flushConn(c).catch(() => {})));
    if (this.fd !== null) {
      await util.syncFile(this, this.fd).catch(() => {});
      if (this.resumable) this.saveMeta();
      this.closeFd();
    }
  }

  async cancel() {
    await this.stopAll();
    for (const f of [this.partPath, this.metaPath]) { try { fs.rmSync(f, { force: true }); } catch {} }
    this.state = 'queued';
  }

  fail(err) {
    if (this.state === 'error') return; // several connections can meet the same full disk
    this.error = err;
    this.state = 'error';
    this._stopping = true;
    if (this._tick) { clearInterval(this._tick); this._tick = null; }
    for (const c of this.conns) if (c.abort) try { c.abort(); } catch {}
    // Told only when the progress is saved: a retry, a new link or a removal then finds the files as they will stay.
    this._failing = Promise.all([...this.conns].map((c) => this.flushConn(c).catch(() => {}))).then(async () => {
      if (this.fd !== null) await util.syncFile(this, this.fd).catch(() => {});
      if (this.fd !== null && this.resumable) this.saveMeta();
      this.closeFd();
      if (this.state !== 'error') return; // removed meanwhile
      this.emit('error', err);
      this.emitUpdate(true);
    });
  }

  closeFd() {
    if (this.fd !== null) { try { fs.closeSync(this.fd); } catch {} this.fd = null; }
  }

  // ---- naming, space, meta ---------------------------------------------------------------------

  // When the name was guessed from the URL, prefer the server's filename and add a missing extension.
  applyServerName(info) {
    if (!this.allowRename) return;
    const dir = path.dirname(this.savePath);
    let name = path.basename(this.savePath);
    const fromServer = util.filenameFromDisposition(info.disposition);
    if (fromServer) name = util.sanitizeFilename(fromServer, name);
    if (!util.extOf(name)) name = util.ensureExt(name, info.mime);
    const target = path.join(dir, name);
    if (target === this.savePath) return;
    this.setSavePath(util.uniquePath(target, this.reserved ? this.reserved() : undefined)); // other downloads' paths too (AU-04)
    this.emit('renamed', this.savePath);
  }

  checkFreeSpace() {
    if (!(this.size > 0)) return;
    try {
      const st = fs.statfsSync(path.dirname(this.savePath));
      const free = Number(st.bavail) * Number(st.bsize);
      if (free > 0 && free < this.size + 16 * 1024 * 1024) {
        const err = new Error(`Not enough disk space: needs ${fmtSize(this.size)}, ${fmtSize(free)} free`);
        err.code = 'NO_SPACE';
        throw err;
      }
    } catch (err) {
      if (err.code === 'NO_SPACE') throw err;
    }
  }

  partsDone() { return this.segments.map((s) => ({ start: s.start, end: s.end === Infinity ? -1 : s.end, done: s.done })); }

  saveMeta(segments = this.partsDone()) {
    if (this.syncError) return; // the last good progress stays
    try {
      const tmp = this.metaPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({
        v: 2, sources: this.sources, size: this.size, resumable: this.resumable, validator: this.validator,
        segments,
      }));
      fs.renameSync(tmp, this.metaPath);
    } catch {}
  }

  loadMeta() {
    try {
      const m = JSON.parse(fs.readFileSync(this.metaPath, 'utf8'));
      if (!Array.isArray(m.segments)) return null;
      if (m.v === 1) {
        // Written by the 0.1.0 engine: parts were { start, end, pos } with pos = next byte to write.
        return {
          v: 2, legacy: true, sources: m.sources, size: m.size, resumable: m.resumable, validator: null,
          segments: m.segments.map((s) => ({ start: s.start, end: s.end, done: Math.max(0, (s.pos ?? s.start) - s.start) })),
        };
      }
      return m.v === 2 ? m : null;
    } catch {
      return null;
    }
  }

  // ---- speed / progress ------------------------------------------------------------------------

  sample(c, bytes) {
    const now = Date.now();
    for (const list of [this._speedSamples, c.samples]) {
      const last = list[list.length - 1];
      if (last && now - last[0] < SAMPLE_MS) last[1] += bytes; else list.push([now, bytes]);
    }
    const cut = now - 3000;
    while (this._speedSamples.length && this._speedSamples[0][0] < cut) this._speedSamples.shift();
    while (c.samples.length && c.samples[0][0] < cut) c.samples.shift();
    const span = c.samples.length > 1 ? (now - c.samples[0][0]) / 1000 : 0;
    c.speed = span > 0.4 ? c.samples.reduce((s, x) => s + x[1], 0) / span : 0;
    // The best one connection reached (for shedSlow): a fast connection may finish its part before c.speed exists.
    c.pumpBytes = (c.pumpBytes || 0) + bytes;
    c.total = (c.total || 0) + bytes;
    const t = now - (c.pumpSince || now);
    if (c.pumpBytes >= 256 * 1024 && t >= 100) this.bestConnSpeed = Math.max(this.bestConnSpeed || 0, (c.pumpBytes * 1000) / t);
  }

  recentSpeed(ms) {
    const cut = Date.now() - ms;
    let total = 0;
    for (const [t, b] of this._speedSamples) if (t >= cut) total += b;
    return total / (ms / 1000);
  }

  speed() { return util.speedOf(this._speedSamples); }

  backoffMs(attempt) { return Math.min(this.retryDelayMs * Math.pow(1.6, attempt), 30000); }

  sleep(ms) { return new Promise((r) => setTimeout(r, Math.max(0, Math.min(Number(ms) || 0, 120000)))); } // never longer than 2 min

  emitUpdate(force = false) {
    const now = Date.now();
    if (!force && now - this._lastEmit < 300) return;
    this._lastEmit = now;
    this.emit('progress', this.progress());
  }

  progress() {
    const received = this.received;
    return {
      id: this.id, state: this.state, size: this.size, received,
      percent: this.size > 0 ? Math.min(100, (received / this.size) * 100) : 0,
      speed: this.state === 'downloading' ? this.speed() : 0, resumable: this.resumable,
      connections: this.activeConns(), directConnections: [...this.conns].filter((c) => !c.closed && c.direct).length,
      error: this.error ? String(this.error.message || this.error) : null,
      errorCode: this.error && this.error.code ? this.error.code : null,
    };
  }
}


// 401/403/404/410 after data was received usually means the download link expired.
function classifyFatal(err, received) {
  if ([401, 403, 404, 410].includes(err.status) && received > 0) {
    const e = new Error(`The download link expired (HTTP ${err.status}). Use “Refresh link” to continue.`);
    e.code = 'LINK_EXPIRED'; e.status = err.status;
    return e;
  }
  return err;
}

// A 206 answer must be the part asked for, of the file we know (Content-Range: bytes <start>-<end>/<total>).
function rangeMatches(headers, from, size) {
  const cr = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec((headers && headers['content-range']) || '');
  return !!cr && Number(cr[1]) === from && (cr[3] === '*' || !(size > 0) || Number(cr[3]) === size);
}

module.exports = { HttpDownload };
